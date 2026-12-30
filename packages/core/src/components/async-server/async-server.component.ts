/**
 * AsyncServer Component - Async server for mock/proxy modes (WebSocket, TCP, gRPC streams).
 *
 * Modes:
 * - Mock: No targetAddress - generates responses via handlers
 * - Proxy: With targetAddress - forwards to target, can intercept/transform
 *
 * Message handling modes:
 * - onMessage: Handles every message, whenever it arrives
 * - waitMessage: Needs one message, which may have arrived before the step starts
 *
 * Key features:
 * - One queue for each connection and direction keeps the order of messages, also when a hook delays one
 * - Links of a test case are its own and end with it
 * - Same connectionId propagated through proxy chain
 * - A proxy sends every message on, unless a hook drops or answers it
 */

import { checkTls, isObject, required } from "../../errors/checks";
import { createError, createWarning, type TestWarning } from "../../errors/create-error";
import { addPlace } from "../../errors/place";
import type { ErrorDetails } from "../../errors/render";
import { TesturioError } from "../../errors/testurio-error";
import { patience, withLimit } from "../../execution/time-limit";
import type {
	Address,
	AsyncValidationOptions,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncProtocol,
	IAsyncServerAdapter,
	Message,
	ProtocolContext,
	TlsConfig,
} from "../../protocols/base";
import { createDeferred, type Deferred, toError } from "../../utils";
import type { AsyncSchemaInput, SchemaLike } from "../../validation";
import { describeComponent } from "../base/arguments";
import type { ComponentAddresses, ComponentRole, ITestCaseContext, Lifetime } from "../base/base.types";
import { stampMetadata, untilAborted } from "../base/base.utils";
import {
	addressCheck,
	addressOrFunctionCheck,
	checkComponentOptions,
	checkedLater,
	checkLifetime,
	protocolCheck,
	switchesCheck,
} from "../base/component-options";
import { formatAddress, isKept, isSameAddress } from "../base/component-roles";
import {
	checkEnvelope,
	connectFailure,
	describeEnding,
	protocolFacts,
	UnexpectedMessages,
	unreadableMessage,
} from "../base/connection-traffic";
import type { HookDecision, StepContext } from "../base/dispatch.types";
import { endingKey } from "../base/ending";
import { ENDS_CHAIN } from "../base/handler-types";
import type { Hook } from "../base/hook.types";
import { typedMatcher } from "../base/hook-index";
import { validatePayload } from "../base/payload-validation";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import { callUser } from "../base/user-function";
import { stepLabel, stepOperation } from "../base/wait-message";
import { isStrict } from "../base/wait-options";
import { AsyncServerStepBuilder } from "./async-server.step-builder";
import type { ServerHandlerContext } from "./async-server.types";
import { declaredLinks, Links, linkOf, usedLink } from "./links";
import { ServerConnection } from "./server-connection";

/** The client may be connected a moment before the server knows it (ms) */
const LINK_LIMIT = 1000;
const RECEIVER_LIMIT = 100;
/** Time for the ends of the connections when the server stops (ms) */
const STOP_LIMIT = 10;

/** The two directions of a connection, with the steps that take part in each */
const DIRECTIONS = {
	message: { steps: new Set(["onMessage", "waitMessage"]), schema: "clientMessage" },
	event: { steps: new Set(["onEvent", "waitEvent"]), schema: "serverMessage" },
} as const;
type Direction = keyof typeof DIRECTIONS;

/** From where and when a message came */
interface Arrival {
	connection: ServerConnection;
	era: number;
	/** On the clock of performance.now(). Those before it on the connection may still be in work. */
	arrivedAt: number;
}

function olderConnectionHint({ params }: Step): string {
	return `a connection was open before the test case. Let a step of the test case connect, or use onConnection("${linkOf(params)}").`;
}

/** Proxies that run in this process, to find a ring that a function has closed */
const runningProxies = new Set<RunningProxy>();

interface RunningProxy {
	readonly name: string;
	getAddresses(): ComponentAddresses;
}

/**
 * Where a proxy connects to: one address, or a choice for each client connection.
 * The function receives the protocol context of the connection (as the matcher of
 * onConnection() does; {} when the protocol has none). A `DisconnectReason` instead of an address refuses the connection.
 */
export type ProxyTarget<TContext = unknown> = Address | RouteChoice<TContext>["choose"];

/** A method, so that AsyncServerOptions of one protocol still fit where those of any protocol are expected */
interface RouteChoice<TContext> {
	choose(context: TContext): ProxyRoute | Promise<ProxyRoute>;
}

export type ProxyRoute = Address | DisconnectReason;

export interface AsyncServerOptions<P extends IAsyncProtocol = IAsyncProtocol> {
	protocol: P;
	listenAddress: Address;
	/** Set for a proxy: the address of the backend, or a function that chooses it */
	targetAddress?: ProxyTarget<ProtocolContext<P>>;
	/** TLS of the server */
	tls?: TlsConfig;
	/** TLS of a proxy for its connection to the backend. Default: `tls` */
	targetTls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: AsyncValidationOptions;
	/** How long it runs: `"scenario"` (default), `"file"` or `"run"`. See the guide "Keep Components Running" */
	lifetime?: Lifetime;
}

export class AsyncServer<P extends IAsyncProtocol = IAsyncProtocol> extends ServiceComponent<
	P,
	AsyncServerStepBuilder<P>
> {
	private readonly _listenAddress: Address;
	private readonly _targetAddress?: ProxyTarget;
	private _settledEndings: string[] = [];
	private readonly _tls?: TlsConfig;
	private readonly _targetTls?: TlsConfig;
	private readonly _schema?: AsyncSchemaInput;
	private readonly _validation?: AsyncValidationOptions;
	private _serverAdapter?: IAsyncServerAdapter;

	/** Connections whose end has not been handled yet, by their id and in the order of their arrival */
	private readonly _connections = new Map<string, ServerConnection>();
	private readonly _links: Links;
	/** Connection of each onConnection() hook, by the id of the hook */
	private readonly _linkedBy = new Map<string, ServerConnection>();
	/** Changes when there may be a new hook for a connection */
	private _connectionHooks = 0;

	/** Steps of the test cases, and those of init() (undefined) */
	private readonly _declared = new Map<string | undefined, Step[]>();
	private readonly _unexpected = new UnexpectedMessages();
	private readonly _warnings = new Map<string | undefined, TestWarning[]>();
	/** Hooks whose wait step runs now */
	private readonly _waitingHooks = new Set<Hook>();

	/** Test cases that register their hooks now, and those that have done so */
	private readonly _registering = new Set<string>();
	private readonly _registered = new Set<string>();
	/** While hooks are registered, new connections wait for them behind this */
	private _gate?: Deferred<void>;

	readonly role: ComponentRole;
	readonly lifetime: Lifetime;
	/** A message belongs to one test case */
	protected override readonly exclusiveHooks = true;

	constructor(name: string, options: AsyncServerOptions<P>) {
		checkComponentOptions(new.target.name, name, options, {
			protocol: protocolCheck("async", "createServer"),
			listenAddress: required(addressCheck(options?.protocol)),
			targetAddress: addressOrFunctionCheck(options?.protocol),
			tls: checkedLater,
			targetTls: checkedLater,
			validation: switchesCheck("validateMessages", "validateEvents"),
			lifetime: checkLifetime,
		});
		super(name, options.protocol);
		this.lifetime = options.lifetime ?? "scenario";
		this.role = options.targetAddress ? "proxy" : "server";
		this._links = new Links(name);
		this._listenAddress = options.listenAddress;
		this._targetAddress = options.targetAddress;
		this._tls = checkTls(options.tls, { ...this.place(), server: true });
		this._targetTls = checkTls(options.targetTls ?? options.tls, this.place());
		this._schema = options.protocol.schema as AsyncSchemaInput | undefined;
		this._validation = options.validation;
	}

	static create<P extends IAsyncProtocol>(name: string, options: AsyncServerOptions<P>): AsyncServer<P> {
		return new AsyncServer<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): AsyncServerStepBuilder<P> {
		const { phase, testCaseId, testCaseName } = context;
		this._unexpected.use(testCaseId);
		const steps = this._declared.get(testCaseId) ?? [];
		this._declared.set(testCaseId, steps);
		const registerStep = (step: Step) => {
			steps.push(step);
			context.registerStep(step);
		};
		return new AsyncServerStepBuilder<P>({ phase, testCaseId, testCaseName, registerStep }, this);
	}

	get isProxy(): boolean {
		return this._targetAddress !== undefined;
	}

	/** Refuse a reason of disconnect() that the protocol cannot send */
	checkDisconnect(reason: DisconnectReason): void {
		const invalid = this.protocol.checkDisconnect?.(reason);
		if (!invalid) return;
		const { part, expected, received, cause } = invalid;
		const argument = part ? `reason.${part}` : "reason";
		const details = { owner: describeComponent(this), method: "disconnect", argument, expected, received };
		throw createError("ERR_INVALID_ARGUMENT", details, { cause });
	}

	/** Address on which the server listens. With port 0 it is known after the start, if the protocol tells it. */
	get address(): Address | undefined {
		return this._serverAdapter?.address ?? (this._listenAddress.port === 0 ? undefined : this._listenAddress);
	}

	/** A target that a function chooses for each connection is not known here */
	getAddresses(): ComponentAddresses {
		const target = typeof this._targetAddress === "function" ? undefined : this._targetAddress;
		return { listen: this.address ?? this._listenAddress, target };
	}

	get validationOptions(): AsyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const { testCaseId, type } = step;
		this._unexpected.hooksOf(testCaseId);
		if (testCaseId !== undefined && !this._registered.has(testCaseId)) this.closeGate(testCaseId);
		if (type === "onConnection") this._connectionHooks++;
		return super.registerHook(step, step.mode === "wait");
	}

	/** Hold new connections until their hooks exist, unless another test case would have to wait as well */
	private closeGate(testCaseId: string): void {
		this._registering.add(testCaseId);
		if (this._registered.size === 0) this._gate ??= createDeferred();
	}

	private openGate(): void {
		this._gate?.resolve();
		this._gate = undefined;
	}

	private noteRegistered(testCaseId: string | undefined): void {
		if (testCaseId === undefined || this._registered.has(testCaseId)) return;
		this._registering.delete(testCaseId);
		this._registered.add(testCaseId);
		this.openGate();
	}

	async afterHooksRegistered(testCaseId: string): Promise<void> {
		this.checkLinks(testCaseId);
		this.noteRegistered(testCaseId);
	}

	/** A name that no step gives to a connection is a mistake, and would only be found by a timeout */
	private checkLinks(testCaseId: string): void {
		const links = this.linksOf(testCaseId);
		for (const step of this._declared.get(testCaseId) ?? []) {
			const linkId = usedLink(step);
			if (linkId === undefined || links.has(linkId)) continue;
			throw addPlace(this._links.unknown(linkId, links), {
				testCase: step.testCaseName,
				stepName: stepLabel(step),
				componentType: this.kind,
				component: this.name,
			});
		}
	}

	private linksOf(testCaseId: string | undefined): Set<string> {
		const steps = [...(this._declared.get(undefined) ?? []), ...(this._declared.get(testCaseId) ?? [])];
		return new Set(steps.flatMap(declaredLinks));
	}

	clearHooks(testCaseId?: string): void {
		this._unexpected.end(testCaseId);
		if (testCaseId === undefined) {
			const states = [this._declared, this._warnings, this._links, this._linkedBy];
			for (const state of [...states, this._registering, this._registered]) state.clear();
		} else {
			for (const state of [this._declared, this._warnings, this._links]) state.delete(testCaseId);
			for (const ids of [this._registering, this._registered]) ids.delete(testCaseId);
			for (const hook of this.hooks) if (hook.testCaseId === testCaseId) this._linkedBy.delete(hook.id);
			for (const connection of this._connections.values()) {
				if (connection.owner === testCaseId) connection.owner = undefined;
			}
		}
		if (this._registering.size === 0) this.openGate();
		super.clearHooks(testCaseId);
	}

	getWarnings(testCaseId: string): readonly TestWarning[] {
		const unexpected = this._unexpected.warnings(testCaseId, this.place());
		return [...unexpected, ...(this._warnings.get(testCaseId) ?? []), ...super.getWarnings(testCaseId)];
	}

	/** @internal */
	describeWait(step: Step, steps?: readonly Step[]): ErrorDetails | undefined {
		return this._unexpected.explain(super.describeWait(step, steps), stepOperation(step));
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		// The steps of after() run also when the registration has failed
		this.noteRegistered(step.testCaseId);
		switch (step.type) {
			case "onMessage":
			case "onEvent":
			case "onConnection":
			case "onDisconnect":
			case "onBackendDisconnect":
				// Hook steps are no-op - triggered by incoming messages/events/connections
				break;
			case "waitMessage":
				await this.executeWait(step, context);
				break;
			case "waitEvent":
				await this.executeWait(step, context);
				break;
			case "waitConnection":
				return this.executeWaitConnection(step, context);
			case "waitDisconnect":
				await this.executeWait(step, context);
				await this.executeHandlers(step, undefined);
				break;
			case "sendEvent":
				return this.executeSendEvent(step);
			case "broadcast":
				return this.executeBroadcast(step);
			case "disconnect":
				return this.executeDisconnect(step);
			default:
				throw this.unknownStep(step);
		}
	}

	/** Wait for the hook of a step. The handlers of a message have run then, those of other waits run in the step. */
	private async executeWait(step: Step, context?: StepContext): Promise<unknown> {
		const { timeout = 5000 } = step.params as { timeout?: number };
		const hook = this.hookOf(step);
		const linkId = linkOf(step.params);
		const connection = linkId === undefined ? undefined : this._links.get(linkId, step.testCaseId);
		// A message that has arrived, or the error that it caused, comes first
		if (connection?.isDone && !hook.taken) {
			await Promise.race([hook.pending?.promise, Promise.reject(this.notConnected(step, connection))]);
		}

		this._waitingHooks.add(hook);
		try {
			return await this.awaitHook(hook, timeout, context);
		} finally {
			this._waitingHooks.delete(hook);
			if (!hook.persistent) this.removeHook(hook.id);
		}
	}

	private async executeWaitConnection(step: Step, context?: StepContext): Promise<void> {
		const hook = this.hookOf(step);
		const startedAt = performance.now();
		let connection: unknown;
		try {
			connection = await this.executeWait(step, context);
		} catch (error) {
			const older = isStrict(step) ? this.findOlderConnection(hook) : undefined;
			const isTimeout = error instanceof TesturioError && error.code === "ERR_WAIT_TIMEOUT";
			if (!isTimeout || !older) throw error;
			throw this.strictOrderError(step, startedAt - older.arrivedAt, olderConnectionHint(step));
		}
		if (connection instanceof ServerConnection) {
			await this.executeHandlers(step, connection.context, { connectionId: connection.adapter.id });
		}
	}

	protected override waitHint(step: Step): string | undefined {
		const hook = step.type === "waitConnection" ? this.findHookByStepId(step.id) : undefined;
		if (!hook || !this.findOlderConnection(hook)) return undefined;
		return olderConnectionHint(step);
	}

	/** One that the test case would have taken, but which was open before it began */
	private findOlderConnection(hook: Hook): ServerConnection | undefined {
		return [...this._connections.values()].find(
			(connection) => connection.isOpen && connection.owner === undefined && this.acceptsConnection(hook, connection)
		);
	}

	private async executeSendEvent(step: Step): Promise<void> {
		const params = step.params as {
			linkId: string;
			eventType: string;
			payload: ValueOrFactory<unknown>;
		};
		const message = await this.resolveEvent(step, params.eventType, params.payload);
		const connection = await this.linkedConnection(step, params.linkId);
		if (!connection.isOpen) throw this.notConnected(step, connection);
		try {
			await connection.adapter.send(message);
		} catch (error) {
			throw error instanceof TesturioError
				? error.withPlace({ ...this.place(), method: step.type, operation: params.eventType })
				: error;
		}
	}

	private async executeBroadcast(step: Step): Promise<void> {
		const { eventType, payload } = step.params as { eventType: string; payload: ValueOrFactory<unknown> };
		const message = await this.resolveEvent(step, eventType, payload);
		const findOpen = () => {
			const open = [...this._connections.values()].filter((connection) => connection.isOpen);
			return open.length > 0 ? open : undefined;
		};
		const connections = (await this._links.wait(findOpen, RECEIVER_LIMIT)) ?? [];
		if (connections.length === 0) {
			const details = { ...this.place(), method: step.type, operation: eventType };
			const warnings = this._warnings.get(step.testCaseId) ?? [];
			this._warnings.set(step.testCaseId, [...warnings, createWarning("WARN_NO_RECEIVER", details)]);
		}
		await Promise.all(connections.map((connection) => this.sendToClient(connection, message)));
	}

	/** The event of a step. It must match its schema. */
	private async resolveEvent(step: Step, type: string, value: ValueOrFactory<unknown>): Promise<Message> {
		const payload = await this.resolve(step, value);
		stampMetadata(step, { message: payload });
		this.checkOutgoing(step.testCaseId, { operation: type, direction: "serverMessage", message: payload });
		if (this._validation?.validateEvents !== false) this.autoValidate(type, "serverMessage", payload);
		return { type, payload };
	}

	private async executeDisconnect(step: Step): Promise<void> {
		const { linkId, reason } = step.params as { linkId: string; reason?: DisconnectReason };
		const connection = await this.linkedConnection(step, linkId);
		if (!connection.isOpen) return;

		// Close triggers onClose handler which handles cleanup and disconnect callbacks
		this.noteSettledEnding(reason);
		await connection.close(reason);
	}

	/** Its hooks for the end of a connection run when the other side has confirmed that end */
	runningHandlers(testCaseId?: string): ReadonlyArray<Promise<unknown>> {
		const ending = [...this._connections.values()].flatMap(({ owner, closing }) =>
			closing && (owner === undefined || owner === testCaseId) ? [closing] : []
		);
		return [...super.runningHandlers(testCaseId), ...ending];
	}

	/** The connection with this name, which may arrive only now or have ended */
	private async linkedConnection(step: Step, linkId: string): Promise<ServerConnection> {
		const { testCaseId } = step;
		const find = () => this._links.get(linkId, testCaseId);
		const findOpen = () => {
			const connection = find();
			return connection?.isOpen ? connection : undefined;
		};
		if (!find()) for (const connection of this._connections.values()) this.offer(connection, testCaseId);
		// A client may just have connected again
		const connection = (await this._links.wait(findOpen, find() ? RECEIVER_LIMIT : patience(LINK_LIMIT))) ?? find();
		if (!connection) throw this._links.unknown(linkId, this.linksOf(testCaseId));
		return connection;
	}

	private notConnected(step: Step, { ending, endTakenBy }: ServerConnection): Error {
		const other = step.type === "waitDisconnect" ? endTakenBy.get(step.testCaseId) : undefined;
		const taken = other ? `, and ${stepLabel(other)} has taken its end` : "";
		return createError("ERR_NOT_CONNECTED", {
			...this.place(),
			method: step.type,
			operation: stepOperation(step),
			ending: `; "${linkOf(step.params)}" has ended: ${ending ?? "this side closed it"}${taken}`,
			hint: other
				? "remove one of the two steps, each needs an end of its own."
				: `move ${step.type}() before the step that ends the connection.`,
		});
	}

	// =========================================================================
	// Connections
	// =========================================================================

	private handleNewConnection(adapter: IAsyncClientAdapter): void {
		const report = (error: unknown) => this.trackUnhandledError(toError(error));
		const connection = new ServerConnection(adapter, new Set(this._unexpected.testCaseIds), report);
		this._connections.set(adapter.id, connection);

		const gate = this._gate?.promise;
		if (gate) {
			connection.events.add(() => gate);
			connection.messages.add(() => gate);
			connection.messages.add(() => this.admit(connection));
		} else {
			this.admit(connection);
		}

		adapter.onMessage((message) => this.enqueue("message", message, connection));
		adapter.onClose((reason = {}) => {
			const endedAt = performance.now();
			connection.ending ??= describeEnding(reason);
			// Behind the messages that have arrived before
			connection.messages.add(() => this.handleConnectionClosed(connection, reason, endedAt));
		});
		adapter.onError((error) => this.handleConnectionError(error));
		adapter.onEnd?.(() => {
			// Behind its messages. The events of the backend may still come.
			connection.messages.add(async () => (await connection.backend)?.close());
		});

		if (this._targetAddress) connection.backend = this.connectBackend(connection, this._targetAddress);
	}

	private handleConnectionError(error: Error, era?: number): void {
		this.trackUnhandledError(error instanceof TesturioError ? error.withPlace(this.place()) : error, undefined, era);
		const unreadable = unreadableMessage(error);
		if (unreadable) this.noteUnmatched(unreadable);
	}

	/** Give a new connection to one onConnection() hook and to one waitConnection() step */
	private admit(connection: ServerConnection): void {
		connection.offeredAt = this._connectionHooks;
		this._links.noteChange();
		const hooks = this.connectionHooks().filter((hook) => !hook.taken);
		if (hooks.length === 0) return;

		const accepted = hooks.filter((hook) => this.acceptsConnection(hook, connection));
		const free = accepted.filter((hook) => !this._linkedBy.get(hook.id)?.isOpen);
		// One that has had a connection before comes after those that wait for their first
		const unused = free.filter((hook) => !this._linkedBy.has(hook.id));
		if (free.length > 0) {
			this.linkTo(connection, unused.length > 0 ? unused : free);
		} else if (accepted.length > 0) {
			const [{ step, testCaseId }] = accepted;
			this.trackUnhandledError(this._links.duplicate(linkOf(step.params) ?? ""), testCaseId);
		} else {
			this._unexpected.note("connection", "", hooks);
		}
	}

	/**
	 * Give a connection from before the test case to its onConnection() hooks. This happens when the
	 * connection is needed: a new one shall get the name first.
	 *
	 * @param testCaseId - The test case that needs it, when that is known
	 */
	private offer(connection: ServerConnection, testCaseId?: string): void {
		if (connection.offeredAt === this._connectionHooks || !connection.isOpen) return;
		if (testCaseId === undefined) connection.offeredAt = this._connectionHooks;
		if (connection.owner !== undefined) return;

		const others = [...connection.arrivedIn].filter((id) => this._unexpected.testCaseIds.has(id));
		const free = this.connectionHooks().filter(
			(hook) =>
				!hook.pending &&
				!this._linkedBy.get(hook.id)?.isOpen &&
				(testCaseId === undefined || hook.testCaseId === testCaseId) &&
				// It belongs to a test case that still runs
				others.every((id) => id === hook.testCaseId) &&
				this.acceptsConnection(hook, connection)
		);
		if (free.length > 0) this.linkTo(connection, free);
	}

	/** Those of the test cases first, so that they can replace the ones of init() */
	private connectionHooks(): Hook[] {
		const hooks = [...this.hooks].filter(({ step }) => step.type === "onConnection" || step.type === "waitConnection");
		return [...hooks.filter((hook) => !hook.persistent), ...hooks.filter((hook) => hook.persistent)];
	}

	private acceptsConnection(hook: Hook, { context }: ServerConnection): boolean {
		const { matcher } = hook.step.params as { matcher?: (context: unknown) => boolean };
		return !matcher || this.acceptedBy(hook, matcher, context);
	}

	private linkTo(connection: ServerConnection, hooks: readonly Hook[]): void {
		const [first] = hooks;
		const other = hooks.find((hook) => !hook.persistent && hook.testCaseId !== first.testCaseId);
		if (other) {
			this.reportConnectionOverlap(first, other);
			return;
		}
		for (const hook of [hooks.find(({ pending }) => !pending), hooks.find(({ pending }) => pending)]) {
			if (!hook) continue;
			try {
				this._links.set(linkOf(hook.step.params) ?? "", hook.testCaseId, connection);
			} catch (error) {
				this.trackUnhandledError(toError(error), hook.testCaseId);
				continue;
			}
			hook.callCount = (hook.callCount ?? 0) + 1;
			this._linkedBy.set(hook.id, connection);
			this.resolveHook(hook, connection, connection.arrivedAt);
		}
	}

	private reportConnectionOverlap(first: Hook, second: Hook): void {
		const error = createError("ERR_OVERLAPPING_MOCK", {
			...this.place(),
			testCaseA: first.step.testCaseName ?? first.testCaseId,
			testCaseB: second.step.testCaseName ?? second.testCaseId,
			kind: "connection",
			operation: linkOf(first.step.params),
			stepA: stepLabel(first.step),
			stepB: stepLabel(second.step),
		});
		for (const hook of [first, second]) {
			this.trackUnhandledError(error, hook.testCaseId);
			if (hook.pending) this.rejectHook(hook, error);
		}
	}

	/** Called when all messages of the client have been handled */
	private handleConnectionClosed(connection: ServerConnection, reason: DisconnectReason, endedAt: number): void {
		this.offer(connection);
		connection.isDone = true;
		this._connections.delete(connection.adapter.id);

		const isLinked = ({ step, testCaseId }: Hook) => {
			const linkId = linkOf(step.params);
			return linkId !== undefined && this._links.get(linkId, testCaseId) === connection;
		};
		const waiting = new Set<string | undefined>();
		const ended = [...this.hooks].filter((hook) => {
			if (!/Disconnect$/.test(hook.step.type) || hook.taken || !isLinked(hook)) return false;
			if (!hook.pending) return true;
			// In each test case one ending is for one wait
			if (waiting.has(hook.testCaseId)) return false;
			waiting.add(hook.testCaseId);
			return true;
		});
		for (const hook of ended) {
			hook.callCount = (hook.callCount ?? 0) + 1;
			// Nothing is waited for here: a handler may take its time
			if (hook.pending) {
				connection.endTakenBy.set(hook.testCaseId, hook.step);
				this.resolveHook(hook, undefined, endedAt);
			} else {
				this.executeHandlers(hook.step, undefined).catch((error) => this.reportOf(hook, error));
			}
		}
		if (ended.every(({ pending }) => pending)) this.noteUnmatched("end of the connection");

		for (const hook of this._waitingHooks) {
			if (!hook.taken && isLinked(hook)) this.rejectHook(hook, this.connectionClosed(hook.step, reason));
		}

		// In proxy mode, close backend connection
		connection.backend.then((backend) => backend?.close()).catch(() => {});
		// A client that only sends nothing more waits for the end of this side. In a proxy the backend decides it.
		if (!this.isProxy && connection.adapter.isConnected) connection.adapter.close().catch(() => {});
		connection.done.resolve();
	}

	private reportOf(hook: Hook, error: unknown): void {
		this.trackHookError(toError(error), hook);
	}

	private connectionClosed(step: Step, reason: DisconnectReason): Error {
		const { awaited, arrived } = this.describeWait(step) ?? {};
		const details = { ...this.place(), awaited, reason: describeEnding(reason), arrived };
		return createError("ERR_CONNECTION_CLOSED", details, { cause: reason.error });
	}

	// =========================================================================
	// Message Handling
	// =========================================================================

	/** Handle a message behind those that arrived before it on this connection */
	private enqueue(direction: Direction, value: unknown, connection: ServerConnection): void {
		const arrival: Arrival = { connection, era: this.era, arrivedAt: performance.now() };
		const queue = direction === "message" ? connection.messages : connection.events;
		queue.add(async () => {
			try {
				const message = await this.receive(direction, value, arrival);
				if (message && direction === "event") await this.sendToClient(connection, message);
				else if (message && this.isProxy) await this.sendToBackend(connection, message);
			} catch (error) {
				this.trackUnhandledError(toError(error), undefined, arrival.era);
			}
		});
	}

	/**
	 * Give a message to its hooks.
	 *
	 * @returns What a proxy sends on: also when a check has failed, so that the other side does not wait.
	 *   undefined when a hook has dropped or answered it, or when its test case has ended. A kept proxy sends
	 *   it on then, because other systems use it as well.
	 */
	private async receive(
		direction: Direction,
		value: unknown,
		{ connection, era, arrivedAt }: Arrival
	): Promise<Message | undefined> {
		try {
			checkEnvelope(value, this.protocol, this.place());
		} catch (error) {
			this.handleConnectionError(toError(error), era);
			return undefined;
		}
		const { type, payload } = value;
		this.offer(connection);
		const accepts = (hook: Hook) => this.belongsTo(hook, direction, connection);

		if (direction === "message" && this._validation?.validateMessages !== false) {
			try {
				this.autoValidate(type, DIRECTIONS[direction].schema, payload);
			} catch (error) {
				this.handleInvalidMessage(value, toError(error), { accepts, era });
				return value;
			}
		}

		const dispatch = this.dispatch({ type, payload }, { proxy: this.isProxy, accepts, arrivedAt });
		if (dispatch.overlap) return value;
		const [first] = dispatch.hooks;
		if (!first) {
			if (!this.isProxy) this._unexpected.note(direction, type, this.hooks.candidates(type), connection.owner);
			return value;
		}

		// Stamp the payload before the handlers run, so that it is visible even if one throws
		for (const { step } of dispatch.hooks) stampMetadata(step, { message: payload });
		const context: ServerHandlerContext = { connectionId: connection.adapter.id };
		// The hooks of a kept server look at the end themselves
		const end = isKept(this) ? undefined : first.end;
		try {
			const work = this.runHooks(dispatch, payload, { context, runWait: true, cut: true });
			const result = await untilAborted(work, end);
			const sent = result && messageOf(value, result.value);
			if (sent && sent !== value && this.isProxy) {
				const { schema } = DIRECTIONS[direction];
				this.checkOutgoing(first.testCaseId, { operation: type, direction: schema, message: sent.payload });
			}
			return sent;
		} catch (error) {
			const { deciding } = dispatch;
			if (end?.aborted || !deciding) return undefined;
			this.reportOf(deciding, error);
			return deciding.step.handlers.some((handler) => ENDS_CHAIN.has(handler.type)) ? undefined : value;
		}
	}

	/** Whether a hook may see the messages of a connection */
	private belongsTo({ step, testCaseId }: Hook, direction: Direction, connection: ServerConnection): boolean {
		if (!DIRECTIONS[direction].steps.has(step.type)) return false;
		if (testCaseId !== undefined && connection.owner !== undefined && testCaseId !== connection.owner) return false;
		const linkId = linkOf(step.params);
		return linkId === undefined || this._links.get(linkId, testCaseId) === connection;
	}

	/** The wait step for this message fails at once; without one the error belongs to all test cases */
	private handleInvalidMessage(
		message: Message,
		error: Error,
		{ accepts, era }: { accepts: (hook: Hook) => boolean; era: number }
	): void {
		for (const hook of this.hooks.candidates(message.type)) {
			if (!hook.pending || hook.taken || !accepts(hook) || !this.matches(hook, message)) continue;
			this.failWait(hook, error);
			return;
		}
		this.trackUnhandledError(error, undefined, era);
		this.noteUnmatched(message.type, undefined, message.payload);
	}

	/** Messages for a client that has just left are lost, as in every network */
	private async sendToClient({ adapter, ending }: ServerConnection, message: Message): Promise<void> {
		try {
			await adapter.send(message);
		} catch (error) {
			if (ending !== undefined || !adapter.isConnected) return;
			throw error instanceof TesturioError ? error.withPlace(this.place()) : error;
		}
	}

	private async sendToBackend(connection: ServerConnection, message: Message): Promise<void> {
		// Without a backend the reason was reported already
		const backend = await connection.backend;
		if (!backend) return;
		try {
			await backend.send(message);
		} catch (error) {
			// Its end is reported on its own
			if (!backend.isConnected) return;
			if (error instanceof TesturioError) throw error.withPlace(this.place());
			throw this.upstreamError(formatAddress(this.getAddresses().target), message.type, error);
		}
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		if (!Object.values(DIRECTIONS).some(({ steps }) => steps.has(step.type))) {
			return typedMatcher([], () => false);
		}

		const expected = stepOperation(step) ?? "";
		const { matcher } = step.params as { matcher?: (payload: unknown) => boolean };
		return typedMatcher([expected], (message) => {
			const { type, payload } = message as Message;
			return type === expected && (!matcher || matcher(payload));
		});
	}

	// =========================================================================
	// Schema Lookup
	// =========================================================================

	/**
	 * Look up schema for a message type by key and direction.
	 * Used by validate handler and auto-validation.
	 */
	lookupSchema(key: string, direction: string): SchemaLike | undefined {
		if (!this._schema) return undefined;
		if (direction === "clientMessage") return this._schema.clientMessages?.[key];
		if (direction === "serverMessage") return this._schema.serverMessages?.[key];
		return undefined;
	}

	protected schemaNames(direction: string): string[] {
		const { clientMessages, serverMessages } = this._schema ?? {};
		return Object.keys((direction === "clientMessage" ? clientMessages : serverMessages) ?? {});
	}

	/**
	 * Auto-validate data against registered schema.
	 * No-op if no schema is registered for the given key/direction.
	 */
	private autoValidate(operation: string, direction: string, data: unknown): void {
		const schema = this.lookupSchema(operation, direction);
		if (!schema) return;
		const place = { ...this.place(), kind: "Auto-validation", operation, direction };
		validatePayload(data, { place, schema, known: [] });
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	protected async executeHandler<TContext = unknown>(
		handler: Handler,
		step: Step,
		payload: unknown,
		context?: TContext
	): Promise<unknown> {
		const params = handler.params as Record<string, unknown>;
		const { connectionId } = (context ?? {}) as Partial<ServerHandlerContext>;
		const connection = connectionId === undefined ? undefined : this._connections.get(connectionId);
		const signal = this.endOf(step.testCaseId);

		switch (handler.type) {
			case "mockEvent": {
				// Send event to the triggering connection (not broadcast)
				const eventType = params.eventType as string;
				const eventHandler = params.handler as (p: unknown) => unknown | Promise<unknown>;
				const answer = await untilAborted(
					this.callUser(step, "mockEvent", () => eventHandler(payload)),
					isKept(this) ? signal : undefined
				);
				// The client gets its answer from the backend then
				if (!answer) throw signal?.reason;
				const eventPayload = answer.value;
				const event = { operation: eventType, direction: "serverMessage", message: eventPayload } as const;
				this.checkOutgoing(step.testCaseId, event);

				// Auto-validate outgoing mock event
				if (this._validation?.validateEvents !== false) {
					this.autoValidate(eventType, "serverMessage", eventPayload);
				}
				// Nothing was sent, so the message of a kept proxy goes to the backend
				if (signal?.aborted && isKept(this)) throw signal.reason;
				if (connection && !signal?.aborted) {
					await this.sendToClient(connection, { type: eventType, payload: eventPayload });
				}
				return undefined;
			}

			case "transform": {
				const result = await this.executeCommonHandler(handler, step, payload, signal);
				const operation = stepOperation(step);
				// The types refuse it, JavaScript does not. The other side would get nothing, and the test would pass
				if (result !== undefined || payload === undefined || operation === undefined) return result;
				throw createError("ERR_INVALID_ANSWER", {
					...this.place(),
					method: "transform",
					operation,
					received: "undefined",
					expected: "the message, or drop() to stop it",
				});
			}

			case "link":
				if (connection) this._links.set(params.linkId as string, step.testCaseId, connection);
				return undefined;

			case "onDisconnect":
				await this.callUser(step, "handler", params.handler as () => void);
				return undefined;

			default:
				return this.executeCommonHandler(handler, step, payload, signal);
		}
	}

	// =========================================================================
	// Backend of a proxy
	// =========================================================================

	/**
	 * Open the proxy's own connection for a client, with the same connectionId. A failure ends the
	 * client and is reported here.
	 */
	private async connectBackend(
		connection: ServerConnection,
		target: ProxyTarget
	): Promise<IAsyncClientAdapter | undefined> {
		const { adapter } = connection;
		const { era } = this;
		try {
			const route = typeof target === "function" ? await this.chooseRoute(connection, target) : target;
			if (!("host" in route)) {
				this.noteSettledEnding(route);
				await adapter.close(route);
				return undefined;
			}
			const backend = await this.openBackend(connection, route);
			this.setupBackendHandlers(connection, backend);
			return backend;
		} catch (error) {
			this.trackUnhandledError(toError(error), undefined, era);
			// The client is told what the user threw, not where in the test
			const isUpstream = error instanceof TesturioError && error.code === "ERR_UPSTREAM";
			adapter.close({ error: toError((isUpstream && error.cause) || error) }).catch(() => {});
			return undefined;
		}
	}

	private async openBackend(connection: ServerConnection, address: Address): Promise<IAsyncClientAdapter> {
		try {
			return await this.protocol.createClient({
				targetAddress: address,
				tls: this._targetTls,
				connectionId: connection.adapter.id, // Use same ID for consistent chain
				connectParams: connection.adapter.forwardParams,
			});
		} catch (error) {
			throw this.upstreamError(formatAddress(address), "connection", error);
		}
	}

	private async chooseRoute(connection: ServerConnection, target: Exclude<ProxyTarget, Address>): Promise<ProxyRoute> {
		const place = { component: this.name, componentType: this.kind, function: "targetAddress" };
		const { timeout } = protocolFacts(this.protocol);
		let route: ProxyRoute;
		try {
			const work = callUser(() => target(connection.context), place);
			route = await withLimit(work, patience(timeout), () => new Error(`it gave no address within ${timeout} ms`));
		} catch (error) {
			const thrown = error instanceof TesturioError && error.code === "ERR_HANDLER_THREW" ? error.cause : error;
			throw this.upstreamError("of targetAddress()", "connection", thrown);
		}
		// Without an address it is the reason why the client is refused
		if (isObject(route) && !("host" in route) && !("port" in route)) return route;
		addressCheck(this.protocol)(describeComponent(this), "targetAddress()", route);
		const address = route as Address;
		const ring = this.findRing(address);
		if (ring) throw createError("ERR_PROXY_LOOP", { component: this.name, ring });
		return address;
	}

	/** The way back to this proxy when it connects to `target` */
	private findRing(target: Address): string | undefined {
		const route: RunningProxy[] = [];
		const next = (address: Address | undefined) =>
			[...runningProxies].find((proxy) => isSameAddress(address, proxy.getAddresses().listen));
		for (let proxy = next(target); proxy && !route.includes(proxy); proxy = next(proxy.getAddresses().target)) {
			route.push(proxy);
		}
		const self = route.indexOf(this);
		if (self < 0) return undefined;
		const members = [route[self], ...route.slice(0, self + 1)];
		return members.map((proxy) => `${proxy.name} (${formatAddress(proxy.getAddresses().listen)})`).join(" -> ");
	}

	private upstreamError(address: string | undefined, operation: string, cause: unknown): Error {
		const details = { ...this.place(), address, operation, reason: connectFailure(cause) };
		return createError("ERR_UPSTREAM", details, { cause });
	}

	private setupBackendHandlers(connection: ServerConnection, backend: IAsyncClientAdapter): void {
		backend.onMessage((message) => this.enqueue("event", message, connection));

		backend.onClose((reason) => {
			// A failure, unless onBackendDisconnect() or a disconnect hook of the client expects it
			if (reason?.error && this.expectsBackendEnding(reason)) {
				this.noteSettledEnding(reason);
			} else if (reason?.error) {
				const ending = endingKey(this.address ?? this._listenAddress, reason);
				this.unhandledErrors.push({ error: reason.error, ending });
			}

			// Close the client connection in the same way, behind the events that have arrived before
			connection.events.add(() => connection.adapter.close(reason).catch(() => {}));
		});

		backend.onError((error) => this.handleConnectionError(error));
	}

	private expectsBackendEnding(reason: DisconnectReason): boolean {
		return [...this.hooks].some((hook) => {
			if (hook.step.type !== "onBackendDisconnect") return false;
			const { matcher } = hook.step.params as { matcher?: (reason: DisconnectReason) => boolean };
			return !matcher || this.acceptedBy(hook, matcher, reason);
		});
	}

	/** The client may expect it too, but there is no failure for it: it must not excuse another error of the backend. */
	private noteSettledEnding(reason?: DisconnectReason): void {
		if (this.isProxy && reason?.code) this._settledEndings.push(endingKey(this.address ?? this._listenAddress, reason));
	}

	/** @internal */
	getSettledEndings(): ReadonlyArray<string> {
		return this._settledEndings;
	}

	clearUnhandledErrors(testCaseId?: string): void {
		if (testCaseId !== undefined) this._unexpected.start(testCaseId);
		super.clearUnhandledErrors(testCaseId);
		this._settledEndings = [];
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		this._serverAdapter = await this.protocol.createServer({
			listenAddress: this._listenAddress,
			tls: this._tls,
		});
		if (this.isProxy) runningProxies.add(this);

		this._serverAdapter.onConnection((connection) => {
			this.handleNewConnection(connection);
		});
	}

	protected async doStop(): Promise<void> {
		runningProxies.delete(this);
		this.openGate();

		// Close all client connections (triggers onClose which closes backend connections)
		const connections = [...this._connections.values()];
		const ends = connections.map((connection) => connection.done.promise);
		await Promise.all(connections.map(({ adapter }) => adapter.close().catch(() => {})));
		await withLimit(Promise.all(ends), STOP_LIMIT, () => new Error("not confirmed")).catch(() => {});
		this._connections.clear();

		await this._serverAdapter?.stop();
		this._serverAdapter = undefined;
		this.clearHooks();
	}
}

/** What a proxy sends on after its hooks; undefined when one has dropped or answered the message */
function messageOf(message: Message, result: HookDecision<unknown>): Message | undefined {
	if (result.decision === "drop" || result.decision === "answer") return undefined;
	return result.decision === "forward" ? { type: message.type, payload: result.message } : message;
}
