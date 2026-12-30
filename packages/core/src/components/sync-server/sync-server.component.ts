/**
 * Server Component - Sync server for mock/proxy modes (HTTP, gRPC unary).
 *
 * Modes:
 * - Mock: No targetAddress - generates responses via handlers
 * - Proxy: With targetAddress - forwards to target, can intercept/transform
 *
 * Request handling modes:
 * - onRequest: Works regardless of timing
 * - waitRequest: Needs one request, which may have arrived before the step starts
 */

import { isDeepStrictEqual } from "node:util";
import { checkTls, required } from "../../errors/checks";
import { createError, type TestWarning } from "../../errors/create-error";
import { CodecError, TesturioError } from "../../errors/testurio-error";
import type {
	Address,
	InvalidPart,
	ISyncClientAdapter,
	ISyncProtocol,
	ISyncServerAdapter,
	RequestContext,
	RequestOutcome,
	SyncValidationOptions,
	TargetAddress,
	TlsConfig,
} from "../../protocols/base";
import { toRequestResult } from "../../protocols/base";
import { answerWork } from "../../protocols/base/answer-work";
import { toError } from "../../utils";
import type { SchemaLike, SyncSchemaInput } from "../../validation";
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
import { findProxyLoop, isKept } from "../base/component-roles";
import type { Dispatch, HookDecision, StepContext } from "../base/dispatch.types";
import { CHANGES } from "../base/handler-types";
import type { Hook } from "../base/hook.types";
import { validatePayload } from "../base/payload-validation";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step } from "../base/step.types";
import { resolveTarget } from "../base/target-address";
import { stepOperation } from "../base/wait-message";
import { byLikeness } from "./likeness";
import { RequestFindings } from "./request-findings";
import { createRequestMatcher, requestMessage, responseMessage, routeOf, type ServerMessage } from "./request-matcher";
import { SyncServerStepBuilder } from "./sync-server.step-builder";

export interface ServerOptions<P extends ISyncProtocol = ISyncProtocol> {
	protocol: P;
	listenAddress: Address;
	/** Backend of a proxy. A function is asked at the start, for example `() => backend.address`. */
	targetAddress?: TargetAddress;
	tls?: TlsConfig;
	/** TLS from a proxy to its backend. Default: `tls` */
	targetTls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: SyncValidationOptions;
	/** How long it runs: `"scenario"` (default), `"file"` or `"run"`. See the guide "Keep Components Running" */
	lifetime?: Lifetime;
}

/** What the handlers of a hook need besides the message */
interface HandlerContext {
	signal?: AbortSignal;
}

/** A request on its way through a proxy */
interface Passing<T> {
	dispatch: Dispatch;
	result: HookDecision<T>;
	context: RequestContext;
	/** When it arrived */
	era: number;
	/** What a hook got */
	viewOf: (hook: Hook) => T;
}

export class Server<P extends ISyncProtocol = ISyncProtocol> extends ServiceComponent<P, SyncServerStepBuilder<P>> {
	private readonly _listenAddress: Address;
	private readonly _target?: TargetAddress;
	/** The target after the start, when a function chooses it */
	private _targetAddress?: Address;
	private readonly _tls?: TlsConfig;
	private readonly _targetTls?: TlsConfig;
	private readonly _schema?: SyncSchemaInput;
	private readonly _validation?: SyncValidationOptions;
	private _serverAdapter?: ISyncServerAdapter;
	private _clientAdapter?: ISyncClientAdapter;
	/** Requests that a proxy has sent on */
	private readonly forwarded = new Set<Promise<unknown>>();
	/** Clients for earlier addresses of the backend, until their last request has ended */
	private readonly retired = new Set<ISyncClientAdapter>();
	private readonly findings: RequestFindings;
	private requestsInWork = 0;

	readonly role: ComponentRole;
	readonly lifetime: Lifetime;
	protected override readonly exclusiveHooks = true;

	constructor(name: string, options: ServerOptions<P>) {
		checkComponentOptions(new.target.name, name, options, {
			protocol: protocolCheck("sync", "createServer"),
			listenAddress: required(addressCheck(options?.protocol)),
			targetAddress: addressOrFunctionCheck(options?.protocol),
			tls: checkedLater,
			targetTls: checkedLater,
			validation: switchesCheck("validateRequests", "validateResponses"),
			lifetime: checkLifetime,
		});
		super(name, options.protocol);
		this.lifetime = options.lifetime ?? "scenario";
		const { listenAddress, targetAddress, tls, targetTls } = options;
		this.role = targetAddress ? "proxy" : "server";
		this._listenAddress = listenAddress;
		this._target = targetAddress;
		this._targetAddress = typeof targetAddress === "function" ? undefined : targetAddress;
		this._tls = checkTls(tls, { ...this.place(), server: true });
		this._targetTls = targetTls === undefined ? this._tls : checkTls(targetTls, this.place());
		this._schema = options.protocol.schema as SyncSchemaInput | undefined;
		this._validation = options.validation;
		this.findings = new RequestFindings(this.place());
	}

	static create<P extends ISyncProtocol>(name: string, options: ServerOptions<P>): Server<P> {
		return new Server<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): SyncServerStepBuilder<P> {
		return new SyncServerStepBuilder<P>(context, this);
	}

	get isProxy(): boolean {
		return this._target !== undefined;
	}

	/** Where the server listens, with the port that it got for port 0. Known while the server is running. */
	get address(): Address {
		if (this._serverAdapter) return this.boundAddress;
		throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method: "address" });
	}

	private get boundAddress(): Address {
		const port = this._serverAdapter?.address?.port ?? this._listenAddress.port;
		return { ...this._listenAddress, port };
	}

	getAddresses(): ComponentAddresses {
		return { listen: this.boundAddress, target: this._targetAddress };
	}

	get validationOptions(): SyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const hook = await super.registerHook(step, step.type === "waitRequest");
		hook.callCount = 0;
		return hook;
	}

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		return createRequestMatcher(this.protocol, step);
	}

	clearHooks(testCaseId?: string): void | Promise<void> {
		this.findings.clear(testCaseId);
		return super.clearHooks(testCaseId);
	}

	getWarnings(testCaseId: string): readonly TestWarning[] {
		return [...this.findings.warnings(testCaseId), ...super.getWarnings(testCaseId)];
	}

	/** @internal */
	describeLoad(): string | undefined {
		const count = this.requestsInWork;
		return count > 0 ? `${count} ${count === 1 ? "request" : "requests"} in work` : undefined;
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		switch (step.type) {
			case "onRequest":
			case "onResponse":
				// The hook is there since the registration, incoming requests trigger it
				if (context?.steps) this.findings.checkReachable(step, context.steps);
				break;
			case "waitRequest":
				await this.executeWaitRequest(step, context);
				break;
			default:
				throw this.unknownStep(step);
		}
	}

	private async executeWaitRequest(step: Step, context?: StepContext): Promise<void> {
		const { timeout = 5000 } = step.params as { timeout?: number };
		const hook = this.hookOf(step);
		try {
			// The handlers ran when the request arrived, also before this step
			await this.awaitHook(hook, timeout, context);
		} finally {
			if (!hook.persistent) this.removeHook(hook.id);
		}
	}

	// =========================================================================
	// Request Handling
	// =========================================================================

	async handleIncomingRequest(
		type: string,
		request: P["$request"],
		context: RequestContext = {}
	): Promise<RequestOutcome<P["$response"]>> {
		this.requestsInWork++;
		try {
			return await this.answer(type, request, context);
		} finally {
			this.requestsInWork--;
		}
	}

	private async answer(
		type: string,
		request: P["$request"],
		context: RequestContext
	): Promise<RequestOutcome<P["$response"]>> {
		const { era } = this;
		const dispatch = this.dispatchMessage(requestMessage(type, request));
		const views = this.prepareRequest(type, request, dispatch);
		const viewOf = (hook: Hook) => views.get(hook) ?? request;

		const result = await this.runChains(dispatch, request, { ...context, viewOf });
		switch (result.decision) {
			case "answer":
				for (const { step } of dispatch.hooks) stampMetadata(step, { response: result.answer });
				return { kind: "answer", response: result.answer };
			case "drop":
				return { kind: "drop" };
			default:
				if (this.isProxy) return this.passOn(type, request, { dispatch, result, context, era, viewOf });
				if (era !== this.era) return { kind: "unhandled" };
				this.findings.noteUnexpected(type, {
					unhandled: context.unhandled,
					testCaseIds: ownersOf(dispatch) ?? this.runningTestCases,
					hooks: this.hooks,
				});
				return { kind: "unhandled" };
		}
	}

	private dispatchMessage(message: ServerMessage): Dispatch {
		const dispatch = this.dispatch(message, { proxy: this.isProxy });
		if (dispatch.overlap) throw dispatch.overlap;
		// A mock server gives no answer when its hook fails, also when that one only looks at the message
		const deciding = dispatch.deciding ?? (this.isProxy ? undefined : dispatch.hooks[0]);
		return { ...dispatch, deciding };
	}

	/** Run the handlers of all hooks. An error of the deciding one is thrown, for the client. */
	private async runChains<T>(
		dispatch: Dispatch,
		message: T,
		{ signal, viewOf }: HandlerContext & { viewOf?: (hook: Hook) => T }
	): Promise<HookDecision<T>> {
		const { deciding, wait } = dispatch;
		try {
			return await this.runHooks(dispatch, message, { context: { signal }, runWait: true, cut: this.isProxy, viewOf });
		} catch (error) {
			// That of a wait is known
			if (deciding !== wait) this.trackUnhandledError(toError(error), deciding?.testCaseId);
			throw error;
		}
	}

	/** Send a request to the backend and return its response through the hooks */
	private async passOn(
		type: string,
		request: P["$request"],
		{ dispatch, result, context, era, viewOf }: Passing<P["$request"]>
	): Promise<RequestOutcome<P["$response"]>> {
		const { deciding, hooks } = dispatch;
		const owner = deciding ?? hooks[0];
		let received: P["$response"];
		try {
			// A hook may also have written into what it got
			const seen = owner ? viewOf(owner) : request;
			const message = result.decision === "forward" ? result.message : seen;
			if (deciding && message !== seen) {
				this.checkChange(deciding.step, this.protocol.checkRequest?.(message));
				this.checkOutgoing(deciding.testCaseId, { operation: type, direction: "request", message });
			}
			received = await this.forward(type, message, { received: request, signal: context.signal });
		} catch (error) {
			// Nobody waits for the answer any more, which also ends the request to the backend
			if (context.signal?.aborted) return { kind: "drop" };
			// Without a hook it belongs to every test case that runs
			this.trackUnhandledError(toError(error), owner?.testCaseId, era);
			throw error;
		}
		for (const { step } of hooks) stampMetadata(step, { response: received });

		const responses = this.dispatchMessage(responseMessage(type, request, received));
		for (const { step } of responses.hooks) stampMetadata(step, { response: received });
		const returned = await this.runChains(responses, received, context);
		switch (returned.decision) {
			case "answer":
				return { kind: "answer", response: returned.answer };
			case "drop":
				return { kind: "drop" };
			case "forward":
				await this.checkReturned(responses.deciding, type, returned.message, context.signal);
				return { kind: "answer", response: returned.message, received };
			default:
				return { kind: "answer", response: received, received };
		}
	}

	private async checkReturned(
		deciding: Hook | undefined,
		operation: string,
		response: unknown,
		signal: AbortSignal | undefined
	): Promise<void> {
		if (!deciding) return;
		try {
			this.checkChange(deciding.step, await this.checkAnswer(deciding.step, operation, response, signal));
			this.checkOutgoing(deciding.testCaseId, { operation, direction: "response", message: response });
		} catch (error) {
			this.trackHookError(toError(error), deciding);
			throw error;
		}
	}

	/**
	 * Check an answer of the user. It resolves when the body can be sent, or when nobody waits for it any more.
	 *
	 * @param signal - Aborted when the client has left
	 */
	private async checkAnswer(
		{ testCaseId }: Step,
		operation: string,
		answer: unknown,
		signal: AbortSignal | undefined
	): Promise<InvalidPart | undefined> {
		try {
			const invalid = this.protocol.checkAnswer?.(answer);
			const work = invalid ? undefined : answerWork(answer);
			if (!work) return invalid;
			const { done, stop } = work;
			const testCaseIds = testCaseId === undefined ? [...this.runningTestCases] : [testCaseId];
			const noteEnd = stop && this.findings.noteStream(work, operation, testCaseIds);
			try {
				if (await untilAborted(done, anySignal(signal, this.endOf(testCaseId)))) noteEnd?.();
				else stop?.();
			} catch (error) {
				noteEnd?.();
				throw error;
			}
			return undefined;
		} catch (error) {
			throw error instanceof CodecError ? error.withPlace({ ...this.place(), operation }) : error;
		}
	}

	private checkChange(step: Step, invalid: InvalidPart | undefined): void {
		const handler = step.handlers.filter(({ type }) => CHANGES.has(type)).at(-1);
		if (invalid) throw this.invalidAnswer(step, handler?.type ?? step.type, invalid);
	}

	private invalidAnswer(step: Step, method: string, { part, expected, received, cause }: InvalidPart): Error {
		const operation = stepOperation(step);
		const value = part ? `${part} ${received}` : received;
		return createError(
			"ERR_INVALID_ANSWER",
			{ ...this.place(), method, operation, received: value, expected },
			{ cause }
		);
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

		switch (handler.type) {
			case "mockResponse": {
				const answer = params.handler as (payload: unknown) => unknown;
				const end = this.isProxy && isKept(this) ? this.endOf(step.testCaseId) : undefined;
				const outcome = await untilAborted(
					this.callUser(step, "mockResponse", () => answer(payload)),
					end
				);
				// The client gets its answer from the backend then
				if (!outcome) throw end?.reason;
				const response = outcome.value;
				const operation = stepOperation(step) ?? "";
				const { signal } = (context ?? {}) as HandlerContext;
				const invalid = await this.checkAnswer(step, operation, response, signal);
				if (invalid) throw this.invalidAnswer(step, "mockResponse", invalid);
				this.checkOutgoing(step.testCaseId, { operation, direction: "response", message: response });
				const isFailure = this.protocol.describeFailure?.(response) !== undefined;
				if (!isFailure && this._validation?.validateResponses !== false) {
					this.autoValidate(operation, "response", response);
				}
				return response;
			}

			case "validate": {
				const isRegistered = params.schema === undefined && params.lookupDirection === "request";
				const value = isRegistered ? this.schemaView(String(params.lookupKey), payload) : payload;
				return this.executeCommonHandler(handler, step, value);
			}

			default: {
				// No delay() outlives its test case
				const { signal: left } = (context ?? {}) as HandlerContext;
				const signal = anySignal(left, this.endOf(step.testCaseId));
				return this.executeCommonHandler(handler, step, payload, signal);
			}
		}
	}

	// =========================================================================
	// Schema Lookup
	// =========================================================================

	/**
	 * Look up schema for an operation by key and direction.
	 * Used by validate handler and auto-validation.
	 */
	lookupSchema(key: string, direction: string): SchemaLike | undefined {
		if (!this._schema) return undefined;
		const opSchema = this._schema[key];
		if (!opSchema) return undefined;
		if (direction === "request") return opSchema.request;
		if (direction === "response") return opSchema.response;
		return undefined;
	}

	protected schemaNames(direction: string): string[] {
		return Object.keys(this._schema ?? {}).filter((name) => this.lookupSchema(name, direction));
	}

	/** A request as the hooks of an operation get it */
	private requestForHooks(operation: string, request: unknown): unknown {
		return this.protocol.requestForHooks?.(operation, request) ?? request;
	}

	/** A request as the schema of its operation describes it */
	private schemaView(operation: string, request: unknown): unknown {
		return this.protocol.requestForSchema ? this.protocol.requestForSchema(operation, request) : request;
	}

	/** What each hook gets of a request. An error in it, also one of the check, concerns the test cases of the hooks. */
	private prepareRequest(type: string, request: P["$request"], { hooks }: Dispatch): Map<Hook, P["$request"]> {
		try {
			const views = new Map(
				hooks.map((hook) => [hook, this.requestForHooks(stepOperation(hook.step) ?? type, request)])
			);
			for (const [{ step }, view] of views) stampMetadata(step, { request: view });
			this.validateRequest(type, request, hooks);
			return views;
		} catch (reason) {
			const error = toError(reason);
			for (const hook of hooks) {
				if (hook.pending) this.failWait(hook, error);
				else this.trackUnhandledError(error, hook.testCaseId);
			}
			if (hooks.length === 0) this.trackUnhandledError(error);
			throw error;
		}
	}

	/** Which operation a request is about is known from the hooks that take it */
	private validateRequest(type: string, request: unknown, hooks: readonly Hook[]): void {
		if (this._validation?.validateRequests === false) return;
		const operations = new Set(hooks.length > 0 ? hooks.map(({ step }) => stepOperation(step) ?? type) : [type]);
		for (const operation of operations) {
			const value = this.schemaView(operation, this.requestForHooks(operation, request));
			this.autoValidate(operation, "request", value);
		}
	}

	/** Nothing happens without a schema for the operation */
	private autoValidate(operation: string, direction: "request" | "response", value: unknown): void {
		const schema = this.lookupSchema(operation, direction);
		if (!schema) return;
		const place = { ...this.place(), operation, direction, kind: "Auto-validation" };
		validatePayload(value, { place, schema, known: [] });
	}

	/**
	 * Check the operation of a hook where it is declared
	 * @internal
	 */
	checkOperation(method: string, params: { messageType: string; options?: object }): void {
		const { messageType, options } = params;
		const route = routeOf(this.protocol, params, this.place());
		if (!this.protocol.needsRoute || typeof route === "function") return;
		const known = Object.keys(this._schema ?? {});
		const isKnown = known.includes(messageType);
		throw createError("ERR_UNKNOWN_OPERATION", {
			...this.place(),
			operation: messageType,
			reason: isKnown
				? "Its schema has no literal method and path."
				: known.length > 0
					? "The schema does not have it."
					: `${options ? "Its options have no method and path" : "Without method and path"} no request can match it.`,
			known: known.length > 0 ? byLikeness(messageType, known) : "none",
			hint: `${known.length > 0 && !isKnown ? "correct the name, or " : ""}write ${method}("${messageType}", { method: "GET", path: "/..." }).`,
		});
	}

	// =========================================================================
	// Protocol Operations
	// =========================================================================

	/** @param received - The request as it arrived, when a proxy sends it on */
	async forwardRequest(type: string, data?: P["$request"], received?: P["$request"]): Promise<P["$response"]> {
		return this.forward(type, data, { received });
	}

	/** The client of a proxy gets every response, also one that its protocol regards as a failure */
	private async forward(
		type: string,
		data: P["$request"],
		options: { received?: unknown; signal?: AbortSignal }
	): Promise<P["$response"]> {
		if (!this._clientAdapter) {
			throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method: "forwardRequest" });
		}
		const answer = this._clientAdapter.request<P["$request"], unknown>(type, data, options);
		this.forwarded.add(answer);
		try {
			return toRequestResult(await answer).response;
		} catch (error) {
			throw error instanceof TesturioError ? error.withPlace({ ...this.place(), operation: type }) : error;
		} finally {
			this.forwarded.delete(answer);
		}
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		try {
			// Before the first request can arrive
			if (this._target) await this.connectBackend(await resolveTarget(this, this._target));
			this._serverAdapter = await this.protocol.createServer({
				listenAddress: this._listenAddress,
				tls: this._tls,
			});
			this._serverAdapter.onRequest((type, request, context) => this.handleIncomingRequest(type, request, context));
			if (this._target) this._serverAdapter.forwardTo?.(() => this._clientAdapter);
		} catch (error) {
			await this.closeAdapters();
			throw error;
		}
	}

	/** The requests of other clients that are under way still get their answers from the old address */
	async resume(): Promise<void> {
		if (!this._target) return;
		const address = await resolveTarget(this, this._target);
		if (isDeepStrictEqual(address, this._targetAddress)) return;
		const old = this._clientAdapter;
		await this.connectBackend(address);
		if (!old) return;
		const open = [...this.forwarded];
		this.retired.add(old);
		void Promise.allSettled(open).then(async () => {
			await old.close().catch(() => {});
			this.retired.delete(old);
		});
	}

	private async connectBackend(address: Address): Promise<void> {
		const old = this._targetAddress;
		this._targetAddress = address;
		try {
			const loop = findProxyLoop([this]);
			if (loop) throw loop;
			this._clientAdapter = await this.protocol.createClient({ targetAddress: address, tls: this._targetTls });
		} catch (error) {
			this._targetAddress = old;
			throw error;
		}
	}

	protected async doStop(): Promise<void> {
		await this.closeAdapters();
		this.clearHooks();
	}

	private async closeAdapters(): Promise<void> {
		const [server, client] = [this._serverAdapter, this._clientAdapter];
		this._serverAdapter = undefined;
		await server?.stop();
		this._clientAdapter = undefined;
		await Promise.all([client, ...this.retired].map((adapter) => adapter?.close()));
	}
}

function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal {
	return AbortSignal.any(signals.filter((signal) => signal !== undefined));
}

/** Test cases whose hooks took a message; undefined when there is none */
function ownersOf({ hooks }: Dispatch): string[] | undefined {
	const ids = hooks.map(({ testCaseId }) => testCaseId).filter((id) => id !== undefined);
	return ids.length > 0 ? ids : undefined;
}
