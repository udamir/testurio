/**
 * AsyncClient Component - Async client for persistent connections (WebSocket, TCP, gRPC streams).
 *
 * Event handling modes:
 * - onEvent (non-strict): Works regardless of timing
 * - waitEvent (strict): Error if event arrives before step starts
 * - onDisconnect (non-strict) / waitDisconnect (strict): The same for the end of the connection
 *
 * Key features:
 * - Pre-generated connectionId available at design time
 * - Passes connectionId to protocol adapter at runtime
 */

import { checkTls, invalidOption, required } from "../../errors/checks";
import { createError, createWarning, type TestWarning } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { TesturioError } from "../../errors/testurio-error";
import { withLimit } from "../../execution/time-limit";
import type {
	Address,
	AsyncValidationOptions,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncProtocol,
	Message,
	ProtocolConnectParams,
	TargetAddress,
	TlsConfig,
} from "../../protocols/base";
import { createDeferred, type Deferred, generateId, toError } from "../../utils";
import type { AsyncSchemaInput, SchemaLike } from "../../validation";
import type { ComponentAddresses, ITestCaseContext, Lifetime } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import {
	addressOrFunctionCheck,
	checkBooleanOrObject,
	checkComponentOptions,
	checkedLater,
	checkLifetime,
	componentRef,
	protocolCheck,
	switchesCheck,
} from "../base/component-options";
import { formatAddress, isKept } from "../base/component-roles";
import {
	CLOSE_LIMIT,
	checkEnvelope,
	connectFailure,
	describeEnding,
	strictOrderError,
	UnexpectedMessages,
	unreadableMessage,
} from "../base/connection-traffic";
import type { StepContext } from "../base/dispatch.types";
import { endingKey } from "../base/ending";
import type { Hook } from "../base/hook.types";
import { typedMatcher } from "../base/hook-index";
import { validatePayload } from "../base/payload-validation";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import { resolveTarget } from "../base/target-address";
import { stepOperation } from "../base/wait-message";
import { AsyncClientStepBuilder } from "./async-client.step-builder";

type DisconnectMatcher = (reason: DisconnectReason) => boolean;

function getDisconnectMatcher(step: Step): DisconnectMatcher | undefined {
	return (step.params as { matcher?: DisconnectMatcher }).matcher;
}

/** Who opened a connection */
interface ConnectionOwner {
	/** undefined for autoConnect and init(): the connection outlives the test cases */
	testCaseId?: string;
	/** For the text of an error */
	text: string;
}

interface OpenConnection {
	adapter: IAsyncClientAdapter;
	owner: ConnectionOwner;
	address: Address;
	/** Resolved when the adapter reports the end */
	ended: Deferred<void>;
}

export interface AsyncClientOptions<P extends IAsyncProtocol = IAsyncProtocol> {
	protocol: P;
	/** Address of the server, or a function that returns it at every connect */
	targetAddress: TargetAddress;
	tls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: AsyncValidationOptions;
	/**
	 * Connection control.
	 * - `false` / omitted: No auto-connect — requires explicit connect() step (default)
	 * - `true`: Auto-connect on start without params
	 * - `ProtocolConnectParams<P>`: Auto-connect on start with protocol-typed params
	 *
	 * @example Auto-connect without params
	 * autoConnect: true
	 *
	 * @example Auto-connect with WebSocket headers
	 * autoConnect: { headers: { Authorization: 'Bearer token' } }
	 *
	 * @example Auto-connect with gRPC metadata
	 * autoConnect: { metadata: { authorization: 'Bearer token' } }
	 */
	autoConnect?: boolean | ProtocolConnectParams<P>;
	/** `"file"` and `"run"` need `autoConnect`, see `KeptAsyncClientOptions` */
	lifetime?: "scenario";
}

/** A client that keeps its connection. See the guide "Keep Components Running" */
export interface KeptAsyncClientOptions<P extends IAsyncProtocol = IAsyncProtocol>
	extends Omit<AsyncClientOptions<P>, "autoConnect" | "lifetime"> {
	/** `true`, or the parameters of the connection */
	autoConnect: true | ProtocolConnectParams<P>;
	lifetime: "file" | "run";
}

export class AsyncClient<P extends IAsyncProtocol = IAsyncProtocol> extends ServiceComponent<
	P,
	AsyncClientStepBuilder<P>
> {
	private readonly _targetAddress: TargetAddress;
	private readonly _tls?: TlsConfig;
	private readonly _schema?: AsyncSchemaInput;
	private readonly _validation?: AsyncValidationOptions;
	private readonly _autoConnect: boolean;
	private readonly _connectParams?: unknown;
	private _connection?: OpenConnection;
	/** Set while a connection is being opened */
	private _connecting?: ConnectionOwner;
	/** Of autoConnect, while its connection is being opened */
	private _opening?: Promise<void>;
	/**
	 * Connection that the test closed itself and that no new one has replaced,
	 * with the test cases that used the client then: only they may see its ending.
	 */
	private _closedByTest?: { connection: OpenConnection; testCaseIds: Set<string> };
	/** Resolved when the peer has confirmed the last disconnect, or does not do so in time */
	private _closing: Promise<void> = Promise.resolve();
	private _isClosing = false;
	/** Running test cases that use this client, also those without a hook, and what they did not expect */
	private readonly _unexpected = new UnexpectedMessages();
	/** Failed endings that a disconnect hook expected: a proxy does not report them again */
	private _expectedEndings: string[] = [];
	/** How the last connection ended, until the next one */
	private _ending?: string;
	/** Why the last connection ended, when neither the test closed it nor a disconnect hook expected that */
	private _lost?: string;
	/** A kept client has a new connection, and no test case knows it yet */
	private _reconnected?: TestWarning;
	/** The warning about it, by the first test case after that */
	private readonly _reconnectedIn = new Map<string, TestWarning>();
	/** Hooks whose wait step runs now */
	private readonly _waitingHooks = new Set<string>();

	/**
	 * Pre-generated connection ID.
	 * Available immediately at design time (after component construction).
	 * Passed to protocol adapter at runtime for consistent chain propagation.
	 */
	readonly connectionId: string;

	readonly role = "client";
	readonly lifetime: Lifetime;

	constructor(name: string, options: AsyncClientOptions<P> | KeptAsyncClientOptions<P>) {
		checkComponentOptions(new.target.name, name, options, {
			protocol: protocolCheck("async", "createClient"),
			targetAddress: required(addressOrFunctionCheck(options?.protocol)),
			tls: checkedLater,
			validation: switchesCheck("validateMessages", "validateEvents"),
			autoConnect: checkBooleanOrObject,
			lifetime: checkLifetime,
		});
		const { lifetime = "scenario", autoConnect } = options;
		if (lifetime !== "scenario" && !autoConnect) {
			const expected = `true or connection parameters with lifetime "${lifetime}"`;
			const hint = "add autoConnect, a connection of connect() ends with its test case.";
			throw invalidOption(componentRef(new.target.name, name), "autoConnect", expected, autoConnect, hint);
		}
		super(name, options.protocol);
		this.lifetime = lifetime;
		this._targetAddress = options.targetAddress;
		this._tls = checkTls(options.tls, this.place());
		this._schema = options.protocol.schema as AsyncSchemaInput | undefined;
		this._validation = options.validation;
		this._autoConnect = !!options.autoConnect;
		this._connectParams = typeof options.autoConnect === "object" ? options.autoConnect : undefined;
		this.connectionId = generateId("conn_");
	}

	static create<P extends IAsyncProtocol>(
		name: string,
		options: AsyncClientOptions<P> | KeptAsyncClientOptions<P>
	): AsyncClient<P> {
		return new AsyncClient<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): AsyncClientStepBuilder<P> {
		this._unexpected.use(context.testCaseId);
		return new AsyncClientStepBuilder<P>(context, this);
	}

	get targetAddress(): TargetAddress {
		return this._targetAddress;
	}

	/** A target that a function returns is not known here */
	getAddresses(): ComponentAddresses {
		return { target: typeof this._targetAddress === "function" ? undefined : this._targetAddress };
	}

	get validationOptions(): AsyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		this._unexpected.hooksOf(step.testCaseId);
		return super.registerHook(step, step.mode === "wait");
	}

	/** A client with autoConnect is connected at the start of every test case */
	async afterHooksRegistered(testCaseId: string): Promise<void> {
		// A parallel test case has just closed it, so that this one gets the ending
		if (this._closedByTest?.testCaseIds.has(testCaseId)) return;
		await this.resume();
		if (this._reconnected) this._reconnectedIn.set(testCaseId, this._reconnected);
		this._reconnected = undefined;
	}

	/** With autoConnect: connect again if the connection has ended */
	async resume(): Promise<void> {
		// stopKept() may stop it while a scenario runs
		if (!this.isStarted()) return;
		// A parallel test case may have begun this, or a scenario that was cancelled then
		if (!this._autoConnect || this._opening) return this._opening;
		if (this.holder) return;
		// The end of a connection may not have been reported yet
		const reason = this._lost ?? (this._connection && describeEnding({}));
		await this.autoConnect();
		if (this.lifetime === "scenario" || reason === undefined) return;
		this._reconnected = createWarning("WARN_KEPT_RECONNECTED", { ...this.place(), reason });
	}

	async clearHooks(testCaseId?: string): Promise<void> {
		this._unexpected.end(testCaseId);
		// The same test case may run again: that run must not get the ending either
		if (testCaseId) {
			this._closedByTest?.testCaseIds.delete(testCaseId);
			this._reconnectedIn.delete(testCaseId);
		}
		super.clearHooks(testCaseId);
		if (testCaseId) await this.endConnectionOf(testCaseId);
	}

	/** The connection of a test case ends with it, unless another one still uses this client */
	private async endConnectionOf(testCaseId: string): Promise<void> {
		const connection = this._connection;
		if (connection?.owner.testCaseId === testCaseId) {
			const [heir] = this._unexpected.testCaseIds;
			if (heir !== undefined) {
				connection.owner = { ...connection.owner, testCaseId: heir };
				return;
			}
			await this.closeConnection();
		}
		// The next test case shall not meet a connection that is about to end
		await this._closing;
	}

	/** The other side handles a disconnect only when it has arrived there */
	runningHandlers(testCaseId: string): ReadonlyArray<Promise<unknown>> {
		const running = super.runningHandlers(testCaseId);
		return this._isClosing ? [...running, this._closing] : running;
	}

	getWarnings(testCaseId: string): readonly TestWarning[] {
		const reconnected = this._reconnectedIn.get(testCaseId);
		const unexpected = this._unexpected.warnings(testCaseId, this.place());
		return [...(reconnected ? [reconnected] : []), ...unexpected, ...super.getWarnings(testCaseId)];
	}

	/** @internal */
	describeWait(step: Step, steps?: readonly Step[]): ErrorDetails | undefined {
		return this._unexpected.explain(super.describeWait(step, steps), stepOperation(step));
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		switch (step.type) {
			case "connect":
				return this.executeConnect(step);
			case "sendMessage":
				return this.executeSendMessage(step);
			case "disconnect":
				return this.closeConnection();
			case "waitDisconnect":
				return this.executeWaitDisconnect(step, context);
			case "onEvent":
			case "onDisconnect":
				// Hook mode - no-op, triggered by incoming events or the end of the connection
				break;
			case "waitEvent":
				return this.executeWaitEvent(step, context);
			default:
				throw this.unknownStep(step);
		}
	}

	private async executeConnect(step: Step): Promise<void> {
		// Before the factory runs: the step cannot succeed any more
		this.refuseSecondConnection();
		const params = step.params as {
			connectParams?: unknown | (() => unknown);
		};

		const connectParams = await this.resolve<unknown>(step, params.connectParams);

		if (connectParams !== undefined) {
			stampMetadata(step, { payload: connectParams });
		}

		const { testCaseId, testCaseName = testCaseId } = step;
		const text = testCaseId === undefined ? " by init()" : ` by test case "${testCaseName}"`;
		await this.establishConnection({ testCaseId, text }, connectParams);
	}

	private async executeWaitDisconnect(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as { timeout?: number };
		const timeout = params.timeout ?? 5000;

		const hook = this.hookOf(step);

		// Strict ordering check - only without a matcher, as for waitEvent
		if (hook.resolved && !getDisconnectMatcher(step)) {
			throw strictOrderError(hook, this.place(), "onDisconnect");
		}
		if (!hook.resolved && !this.isInUse && this._ending === undefined) throw this.notConnected(step);

		try {
			// Wait for onClose handler to resolve
			const reason = await this.awaitHook(hook, timeout, context);

			// Execute handlers (e.g., assert) with the reason
			await this.executeHandlers(step, reason);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	private async executeSendMessage(step: Step): Promise<void> {
		const params = step.params as {
			messageType: string;
			payload: ValueOrFactory<unknown>;
		};

		const payload = await this.resolve(step, params.payload);
		stampMetadata(step, { message: payload });
		const operation = params.messageType;
		this.checkOutgoing(step.testCaseId, { operation, direction: "clientMessage", message: payload });

		// Auto-validate outgoing message
		if (this._validation?.validateMessages !== false) {
			this.autoValidate(params.messageType, "clientMessage", payload);
		}

		const adapter = this._connection?.adapter;
		if (!adapter?.isConnected) throw this.notConnected(step);

		const message: Message = {
			type: params.messageType,
			payload,
		};

		try {
			await adapter.send(message);
		} catch (error) {
			throw error instanceof TesturioError
				? error.withPlace({ ...this.place(), method: step.type, operation: params.messageType })
				: error;
		}
	}

	private async executeWaitEvent(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			eventType: string;
			matcher?: (payload: unknown) => boolean;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.hookOf(step);

		// Strict ordering check — only when no matcher is provided.
		// With a matcher, pre-resolved hooks are expected (batch send + filtered wait pattern).
		if (hook.resolved && !params.matcher) {
			throw strictOrderError(hook, this.place(), "onEvent");
		}

		// An event that has arrived, or the error that it caused, comes first
		if (!hook.taken && !this.isInUse) {
			await Promise.race([hook.pending?.promise, Promise.reject(this.notConnected(step))]);
		}

		this._waitingHooks.add(hook.id);
		try {
			// Wait for handleIncomingEvent to resolve
			const payload = await this.awaitHook(hook, timeout, context);
			stampMetadata(step, { message: payload });

			// Execute handlers with the payload
			await this.executeHandlers(step, payload);
		} finally {
			this._waitingHooks.delete(hook.id);
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	// =========================================================================
	// Event Handling
	// =========================================================================

	/**
	 * Handle incoming event from server.
	 * Called by adapter.onMessage callback.
	 */
	private handleIncomingEvent(value: unknown): void {
		try {
			checkEnvelope(value, this.protocol, this.place());
		} catch (error) {
			this.handleConnectionError(toError(error));
			return;
		}

		const { type, payload } = value;
		if (this._validation?.validateEvents !== false) {
			try {
				this.autoValidate(type, "serverMessage", payload);
			} catch (error) {
				this.handleInvalidEvent(value, toError(error));
				return;
			}
		}

		const dispatch = this.dispatch({ type, payload });
		if (dispatch.hooks.length === 0) {
			this._unexpected.note("event", type, this.hooks.candidates(type));
			return;
		}

		// Stamp the payload so the reporter can render it, also when a handler fails
		for (const { step } of dispatch.hooks) stampMetadata(step, { message: payload });
		this.runHooks(dispatch, payload).catch((error) => {
			this.trackHookError(toError(error), dispatch.deciding);
		});
	}

	/** For example a message that cannot be decoded. Its type is not known, so no wait step can be told. */
	private handleConnectionError(error: Error): void {
		this.trackUnhandledError(this.placed(error));
		const unreadable = unreadableMessage(error);
		if (unreadable) this.noteUnmatched(unreadable);
	}

	private placed(error: Error): Error {
		return error instanceof TesturioError ? error.withPlace(this.place()) : error;
	}

	/** The wait step for this event fails at once; without one the error belongs to all test cases */
	private handleInvalidEvent(message: Message, error: Error): void {
		for (const hook of this.hooks.candidates(message.type)) {
			if (!hook.pending || hook.taken || !this.matches(hook, message)) continue;
			this.rejectHook(hook, error);
			return;
		}
		this.trackUnhandledError(error);
		this.noteUnmatched(message.type, undefined, message.payload);
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		if (step.type !== "onEvent" && step.type !== "waitEvent") {
			return typedMatcher([], () => false);
		}

		const { eventType, matcher } = step.params as {
			eventType: string;
			matcher?: (payload: unknown) => boolean;
		};
		return typedMatcher([eventType], (message) => {
			const { type, payload } = message as Message;
			return type === eventType && (!matcher || matcher(payload));
		});
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	protected async executeHandler(handler: Handler, step: Step, payload: unknown): Promise<unknown> {
		return this.executeCommonHandler(handler, step, payload);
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
	// Disconnect Handling
	// =========================================================================

	/**
	 * Handle the end of a connection.
	 * A disconnect hook makes the ending expected for its test case. For the others,
	 * an ending that the protocol regards as a failure is an unhandled error.
	 */
	private handleConnectionClosed(connection: OpenConnection, reason: DisconnectReason): void {
		connection.ended.resolve();
		const closedByTest = this._closedByTest?.connection === connection ? this._closedByTest : undefined;
		// A new connection has replaced this one - the hooks wait for the new one
		if (this._connection !== connection && !closedByTest) return;

		// The late ending of a connection that a test case closed does not concern later test cases
		const hooks = closedByTest
			? [...this.hooks].filter((h) => h.testCaseId === undefined || closedByTest.testCaseIds.has(h.testCaseId))
			: [...this.hooks];
		const disconnectHooks = hooks.filter((h) => this.acceptsDisconnect(h, reason));

		if (disconnectHooks.length === 0 && (!closedByTest || hooks.length > 0)) {
			this.noteUnmatched("end of the connection");
		}
		if (reason.error && !closedByTest) {
			this.trackUnexpectedEnding(this.placed(reason.error), disconnectHooks);
			if (disconnectHooks.length > 0) {
				this._expectedEndings.push(endingKey(connection.address, reason));
			}
		}
		this.runDisconnectHooks(disconnectHooks, reason);

		// Waits of later steps stay registered: the test case may connect again before them
		if (this._connection === connection) this._connection = undefined;
		if (!closedByTest) {
			this._ending = `; it has ended: ${describeEnding(reason)}`;
			this._lost = disconnectHooks.length > 0 ? undefined : describeEnding(reason);
		}
		for (const hook of hooks) {
			// One that has its event only runs its handlers
			if (this._waitingHooks.has(hook.id) && !hook.taken) {
				this.rejectHook(hook, this.connectionClosed(hook.step, reason, connection.address));
			}
		}
	}

	private connectionClosed(step: Step, reason: DisconnectReason, target: Address): Error {
		const { awaited, arrived } = this.describeWait(step) ?? {};
		const address = formatAddress(target);
		const details = { ...this.place(), address, awaited, reason: describeEnding(reason), arrived };
		return createError("ERR_CONNECTION_CLOSED", details, { cause: reason.error });
	}

	private notConnected(step: Step): Error {
		return createError("ERR_NOT_CONNECTED", {
			...this.place(),
			method: step.type,
			operation: stepOperation(step),
			ending: this._ending,
		});
	}

	/** Whether a disconnect hook takes this ending; one with a matcher takes one ending only. */
	private acceptsDisconnect(hook: Hook, reason: DisconnectReason): boolean {
		if (hook.step.type === "onDisconnect") return true;
		if (hook.step.type !== "waitDisconnect") return false;

		const matcher = getDisconnectMatcher(hook.step);
		return !matcher || (!hook.resolved && this.acceptedBy(hook, matcher, reason));
	}

	/** @internal */
	getExpectedEndings(): ReadonlyArray<string> {
		return this._expectedEndings;
	}

	clearUnhandledErrors(testCaseId?: string): void {
		if (testCaseId !== undefined) this._unexpected.start(testCaseId);
		super.clearUnhandledErrors(testCaseId);
		this._expectedEndings = [];
	}

	/**
	 * Track the error for the test cases without a disconnect hook.
	 * A hook from init expects the ending for all of them.
	 */
	private trackUnexpectedEnding(error: Error, disconnectHooks: Hook[]): void {
		if (disconnectHooks.length === 0) {
			this.trackUnhandledError(error);
			return;
		}

		const expectedBy = new Set(disconnectHooks.map((h) => h.testCaseId));
		if (expectedBy.has(undefined)) return;

		for (const testCaseId of this._unexpected.testCaseIds) {
			if (!expectedBy.has(testCaseId)) {
				this.trackUnhandledError(error, testCaseId);
			}
		}
	}

	/**
	 * Pass the reason to the disconnect hooks.
	 */
	private runDisconnectHooks(hooks: Hook[], reason: DisconnectReason): void {
		const { code, message } = reason;

		for (const hook of hooks) {
			// Stamp the reason so the reporter can render it, also when an assertion fails
			stampMetadata(hook.step, { message: { code, message } });
			hook.callCount = (hook.callCount ?? 0) + 1;

			if (hook.step.type === "waitDisconnect") {
				// Resolve the hook - executeWaitDisconnect will check hook.resolved for strict ordering
				this.resolveHook(hook, reason);
			} else {
				// onDisconnect (non-strict) - execute handlers immediately
				this.executeHandlers(hook.step, reason).catch((error) => {
					this.trackHookError(toError(error), hook);
				});
			}
		}
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		if (this._autoConnect) await this.autoConnect();
	}

	private async autoConnect(): Promise<void> {
		this._opening = this.establishConnection({ text: " by autoConnect" }, this._connectParams);
		try {
			await this._opening;
		} finally {
			this._opening = undefined;
		}
	}

	/** Who has opened the connection, or is about to */
	private get holder(): ConnectionOwner | undefined {
		return this._connection?.adapter.isConnected ? this._connection.owner : this._connecting;
	}

	/** Also while a connection is about to end: its last events and its end are still to come */
	private get isInUse(): boolean {
		const isReceiving = this._closedByTest?.connection.adapter.isReceiving === true;
		return this._connection !== undefined || this._connecting !== undefined || isReceiving;
	}

	private refuseSecondConnection(): void {
		const { holder } = this;
		if (holder) throw createError("ERR_ALREADY_CONNECTED", { ...this.place(), owner: holder.text });
	}

	private async establishConnection(owner: ConnectionOwner, connectParams?: unknown): Promise<void> {
		this.refuseSecondConnection();
		this._connecting = owner;
		let address: Address | undefined;
		try {
			address = await resolveTarget(this, this._targetAddress);
			const adapter = await this.protocol.createClient({
				targetAddress: address,
				tls: this._tls,
				connectionId: this.connectionId,
				connectParams,
			});
			const connection = { adapter, owner, address, ended: createDeferred<void>() };
			this._closedByTest = undefined;
			this._ending = undefined;
			this._lost = undefined;
			this._connection = connection;
			this.setupConnectionHandlers(connection);
		} catch (error) {
			throw this.connectError(error, address);
		} finally {
			this._connecting = undefined;
		}
	}

	/** Errors of testurio only lack the component */
	private connectError(error: unknown, target: Address | undefined): Error {
		const details = { ...this.place(), address: formatAddress(target) };
		if (error instanceof TesturioError) return error.withPlace(details);
		return createError("ERR_CONNECT", { ...details, reason: connectFailure(error) }, { cause: error });
	}

	/** Close the current connection, if any, on behalf of the test. */
	private async closeConnection(): Promise<void> {
		if (!this._connection) return;

		const connection = this._connection;
		this._closedByTest = { connection, testCaseIds: new Set(this._unexpected.testCaseIds) };
		this._connection = undefined;
		this._ending = "; the test has closed it";
		this._isClosing = true;
		this._closing = withLimit(connection.ended.promise, CLOSE_LIMIT, () => new Error("not confirmed"))
			.catch(() => {})
			.finally(() => {
				this._isClosing = false;
			});
		await connection.adapter.close();
	}

	private setupConnectionHandlers(connection: OpenConnection): void {
		const { adapter } = connection;
		adapter.onMessage((message) => {
			this.handleIncomingEvent(message);
		});

		adapter.onError((error) => {
			this.handleConnectionError(error);
		});

		adapter.onClose((reason = {}) => {
			this.handleConnectionClosed(connection, reason);
		});
	}

	protected async doStop(): Promise<void> {
		// One that opens after the stop would stay open
		if (isKept(this)) await this._opening?.catch(() => {});
		await this.closeConnection();
		// One that waits for the last messages of the other side
		if (this._closedByTest?.connection.adapter.isReceiving) await this._closedByTest.connection.adapter.close();
		this._reconnected = undefined;
		await this.clearHooks();
	}
}
