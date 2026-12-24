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

import type {
	Address,
	AsyncValidationOptions,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncProtocol,
	Message,
	ProtocolConnectParams,
	TlsConfig,
} from "../../protocols/base";
import { generateId } from "../../utils";
import type { AsyncSchemaInput, SchemaLike } from "../../validation";
import { ValidationError } from "../../validation";
import { recordAssertion } from "../base/assertion-recording";
import type { ITestCaseContext } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import { endingKey } from "../base/ending";
import type { Hook } from "../base/hook.types";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import { resolveValue } from "../base/step.types";
import { AsyncClientStepBuilder } from "./async-client.step-builder";

type DisconnectMatcher = (reason: DisconnectReason) => boolean;

function getDisconnectMatcher(step: Step): DisconnectMatcher | undefined {
	return (step.params as { matcher?: DisconnectMatcher }).matcher;
}

/** Whether a disconnect hook takes this ending; one with a matcher takes one ending only. */
function acceptsDisconnect(hook: Hook, reason: DisconnectReason): boolean {
	if (hook.step.type === "onDisconnect") return true;
	if (hook.step.type !== "waitDisconnect") return false;

	const matcher = getDisconnectMatcher(hook.step);
	return !matcher || (!hook.resolved && matcher(reason));
}

function connectionClosedError(hook: Hook, { error }: DisconnectReason): Error {
	const suffix = error ? `: ${error.message}` : "";
	return new Error(`Connection closed while waiting for event (step: ${hook.stepId})${suffix}`);
}

interface EventMessage {
	type: string;
	payload: unknown;
}

export interface AsyncClientOptions<P extends IAsyncProtocol = IAsyncProtocol> {
	protocol: P;
	targetAddress: Address;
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
}

export class AsyncClient<P extends IAsyncProtocol = IAsyncProtocol> extends ServiceComponent<
	P,
	AsyncClientStepBuilder<P>
> {
	private readonly _targetAddress: Address;
	private readonly _tls?: TlsConfig;
	private readonly _schema?: AsyncSchemaInput;
	private readonly _validation?: AsyncValidationOptions;
	private readonly _autoConnect: boolean;
	private readonly _connectParams?: unknown;
	private _connection?: IAsyncClientAdapter;
	/**
	 * Connection that the test closed itself and that no new one has replaced,
	 * with the test cases that used the client then: only they may see its ending.
	 */
	private _closedByTest?: { connection: IAsyncClientAdapter; testCaseIds: Set<string> };
	/** Running test cases that use this client, also those without a hook */
	private readonly _testCaseIds = new Set<string>();
	/** Failed endings that a disconnect hook expected: a proxy does not report them again */
	private _expectedEndings: string[] = [];
	/** How the last connection ended, until the next one */
	private _ending?: DisconnectReason;
	/** Hooks whose wait step runs now */
	private readonly _waitingHooks = new Set<string>();

	/**
	 * Pre-generated connection ID.
	 * Available immediately at design time (after component construction).
	 * Passed to protocol adapter at runtime for consistent chain propagation.
	 */
	readonly connectionId: string;

	constructor(name: string, options: AsyncClientOptions<P>) {
		super(name, options.protocol);
		this._targetAddress = options.targetAddress;
		this._tls = options.tls;
		this._schema = options.protocol.schema as AsyncSchemaInput | undefined;
		this._validation = options.validation;
		this._autoConnect = !!options.autoConnect;
		this._connectParams = typeof options.autoConnect === "object" ? options.autoConnect : undefined;
		this.connectionId = generateId("conn_");
	}

	static create<P extends IAsyncProtocol>(name: string, options: AsyncClientOptions<P>): AsyncClient<P> {
		return new AsyncClient<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): AsyncClientStepBuilder<P> {
		if (context.testCaseId) {
			this._testCaseIds.add(context.testCaseId);
		}
		return new AsyncClientStepBuilder<P>(context, this);
	}

	get targetAddress(): Address {
		return this._targetAddress;
	}

	get validationOptions(): AsyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const withPending = step.type === "waitEvent" || step.type === "waitDisconnect";
		return super.registerHook(step, withPending);
	}

	clearHooks(testCaseId?: string): void | Promise<void> {
		if (testCaseId) {
			this._testCaseIds.delete(testCaseId);
			// The same test case may run again: that run must not get the ending either
			this._closedByTest?.testCaseIds.delete(testCaseId);
		} else {
			this._testCaseIds.clear();
		}
		return super.clearHooks(testCaseId);
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step): Promise<void> {
		switch (step.type) {
			case "connect":
				return this.executeConnect(step);
			case "sendMessage":
				return this.executeSendMessage(step);
			case "disconnect":
				return this.executeDisconnect();
			case "waitDisconnect":
				return this.executeWaitDisconnect(step);
			case "onEvent":
			case "onDisconnect":
				// Hook mode - no-op, triggered by incoming events or the end of the connection
				break;
			case "waitEvent":
				return this.executeWaitEvent(step);
			default:
				throw new Error(`Unknown step type: ${step.type} for AsyncClient ${this.name}`);
		}
	}

	private async executeConnect(step: Step): Promise<void> {
		const params = step.params as {
			connectParams?: unknown | (() => unknown);
		};

		const connectParams =
			typeof params.connectParams === "function" ? (params.connectParams as () => unknown)() : params.connectParams;

		if (connectParams !== undefined) {
			stampMetadata(step, { payload: connectParams });
		}

		await this.establishConnection(connectParams);
	}

	private async executeDisconnect(): Promise<void> {
		await this.closeConnection();
	}

	private async executeWaitDisconnect(step: Step): Promise<void> {
		const params = step.params as { timeout?: number };
		const timeout = params.timeout ?? 5000;

		const hook = this.findHookByStepId(step.id);
		if (!hook) {
			throw new Error(`No hook found for waitDisconnect`);
		}

		// Strict ordering check - only without a matcher, as for waitEvent
		if (hook.resolved && !getDisconnectMatcher(step)) {
			throw new Error(
				`Strict ordering violation: Disconnect happened before waitDisconnect started. ` +
					`Step: ${step.id}. ` +
					`Use onDisconnect() if ordering doesn't matter, or add a matcher to accept an earlier ending.`
			);
		}

		try {
			// Wait for onClose handler to resolve
			const reason = await this.awaitHook(hook, timeout);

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

		const payload = resolveValue(params.payload);
		stampMetadata(step, { message: payload });

		// Auto-validate outgoing message
		if (this._validation?.validateMessages !== false) {
			this.autoValidate(params.messageType, "clientMessage", payload);
		}

		if (!this._connection) {
			throw new Error(`AsyncClient ${this.name} is not connected`);
		}

		const message: Message = {
			type: params.messageType,
			payload,
		};

		await this._connection.send(message);
	}

	private async executeWaitEvent(step: Step): Promise<void> {
		const params = step.params as {
			eventType: string;
			matcher?: (payload: unknown) => boolean;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.findHookByStepId(step.id);
		if (!hook) {
			throw new Error(`No hook found for waitEvent: ${params.eventType}`);
		}

		// Strict ordering check — only when no matcher is provided.
		// With a matcher, pre-resolved hooks are expected (batch send + filtered wait pattern).
		if (hook.resolved && !params.matcher) {
			throw new Error(
				`Strict ordering violation: Event arrived before waitEvent started. ` +
					`Step: ${step.id}, eventType: ${params.eventType}. ` +
					`Use onEvent() if ordering doesn't matter, or add a matcher for filtered wait.`
			);
		}

		if (!hook.resolved && this._ending) {
			throw connectionClosedError(hook, this._ending);
		}

		this._waitingHooks.add(hook.id);
		try {
			// Wait for handleIncomingEvent to resolve
			const payload = await this.awaitHook(hook, timeout);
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
	private handleIncomingEvent(message: Message): void {
		// Auto-validate incoming event
		if (this._validation?.validateEvents !== false) {
			try {
				this.autoValidate(message.type, "serverMessage", message.payload);
			} catch (error) {
				this.trackUnhandledError(error instanceof Error ? error : new Error(String(error)));
				return;
			}
		}

		const eventMessage: EventMessage = {
			type: message.type,
			payload: message.payload,
		};

		const hook = this.findMatchingHook(eventMessage);
		if (!hook) {
			this.noteUnmatched(message.type);
			return;
		}

		const step = hook.step;
		if (!step) {
			return;
		}

		// Stamp incoming event payload so the reporter can render it. For
		// `waitEvent`, the wait step also stamps after `awaitHook` returns —
		// the duplicate write is harmless (same value).
		stampMetadata(step, { message: message.payload });

		if (step.type === "waitEvent") {
			// Resolve hook - wait step will receive payload
			this.resolveHook(hook, message.payload);
		} else {
			// onEvent (non-strict) - execute handlers immediately
			this.executeHandlers(step, message.payload).catch((error) => {
				this.trackUnhandledError(error instanceof Error ? error : new Error(String(error)));
			});
		}
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		if (step.type !== "onEvent" && step.type !== "waitEvent") {
			return () => false;
		}

		const params = step.params as {
			eventType: string;
			matcher?: (payload: unknown) => boolean;
		};

		return (message: unknown): boolean => {
			const msg = message as EventMessage;
			// First check type match
			if (msg.type !== params.eventType) {
				return false;
			}
			// Then check matcher if provided
			if (params.matcher) {
				try {
					return params.matcher(msg.payload);
				} catch {
					return false;
				}
			}
			return true;
		};
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	protected async executeHandler<TContext = unknown>(
		handler: Handler,
		step: Step,
		payload: unknown,
		_context?: TContext
	): Promise<unknown> {
		const params = handler.params as Record<string, unknown>;

		switch (handler.type) {
			case "assert": {
				const predicate = params.predicate as (p: unknown) => boolean | undefined | Promise<boolean | undefined>;
				const description = handler.description;
				try {
					const result = await predicate(payload);
					if (result === false) {
						const errorMsg = description ? `Assertion failed: ${description}` : "Assertion failed";
						recordAssertion(step, { passed: false, description, error: errorMsg });
						throw new Error(errorMsg);
					}
					recordAssertion(step, { passed: true, description });
					return undefined;
				} catch (err) {
					if (err instanceof Error && !err.message.startsWith("Assertion failed")) {
						recordAssertion(step, { passed: false, description, error: err.message });
					}
					throw err;
				}
			}

			case "transform": {
				const transformFn = params.handler as (p: unknown) => unknown | Promise<unknown>;
				return await transformFn(payload);
			}

			case "validate": {
				const explicitSchema = params.schema as SchemaLike | undefined;
				const lookupKey = params.lookupKey as string;
				const lookupDirection = params.lookupDirection as string;

				const schema = explicitSchema ?? this.lookupSchema(lookupKey, lookupDirection);
				if (!schema) {
					throw new ValidationError(`No schema registered for '${lookupKey}' (${lookupDirection})`, {
						componentName: this.name,
						operationId: lookupKey,
						direction: lookupDirection,
					});
				}

				try {
					return schema.parse(payload);
				} catch (cause) {
					if (cause instanceof ValidationError) throw cause;
					throw new ValidationError(`Validation failed for ${this.name} '${lookupKey}' (${lookupDirection})`, {
						componentName: this.name,
						operationId: lookupKey,
						direction: lookupDirection,
						cause,
					});
				}
			}

			default:
				return undefined;
		}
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

	/**
	 * Auto-validate data against registered schema.
	 * No-op if no schema is registered for the given key/direction.
	 */
	private autoValidate(key: string, direction: string, data: unknown): void {
		const schema = this.lookupSchema(key, direction);
		if (!schema) return;

		try {
			schema.parse(data);
		} catch (cause) {
			throw new ValidationError(`Auto-validation failed for ${this.name} '${key}' (${direction})`, {
				componentName: this.name,
				operationId: key,
				direction,
				cause,
			});
		}
	}

	// =========================================================================
	// Disconnect Handling
	// =========================================================================

	/**
	 * Handle the end of a connection.
	 * A disconnect hook makes the ending expected for its test case. For the others,
	 * an ending that the protocol regards as a failure is an unhandled error.
	 */
	private handleConnectionClosed(connection: IAsyncClientAdapter, reason: DisconnectReason): void {
		const closedByTest = this._closedByTest?.connection === connection ? this._closedByTest : undefined;
		// A new connection has replaced this one - the hooks wait for the new one
		if (this._connection !== connection && !closedByTest) return;

		// The late ending of a connection that a test case closed does not concern later test cases
		const hooks = closedByTest
			? [...this.hooks].filter((h) => h.testCaseId === undefined || closedByTest.testCaseIds.has(h.testCaseId))
			: [...this.hooks];
		const disconnectHooks = hooks.filter((h) => acceptsDisconnect(h, reason));

		if (disconnectHooks.length === 0) {
			this.noteUnmatched("end of the connection");
		}
		if (reason.error && !closedByTest) {
			this.trackUnexpectedEnding(reason.error, disconnectHooks);
			if (disconnectHooks.length > 0) {
				this._expectedEndings.push(endingKey(this._targetAddress, reason));
			}
		}
		this.runDisconnectHooks(disconnectHooks, reason);

		// Waits of later steps stay registered: the test case may connect again before them
		this._ending = reason;
		for (const hook of hooks) {
			if (this._waitingHooks.has(hook.id) && !hook.resolved) {
				this.rejectHook(hook, connectionClosedError(hook, reason));
			}
		}
	}

	/** @internal */
	getExpectedEndings(): ReadonlyArray<string> {
		return this._expectedEndings;
	}

	clearUnhandledErrors(testCaseId?: string): void {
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

		for (const testCaseId of this._testCaseIds) {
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

			if (hook.step.type === "waitDisconnect") {
				// Resolve the hook - executeWaitDisconnect will check hook.resolved for strict ordering
				this.resolveHook(hook, reason);
			} else {
				// onDisconnect (non-strict) - execute handlers immediately
				this.executeHandlers(hook.step, reason).catch((error) => {
					this.trackUnhandledError(error instanceof Error ? error : new Error(String(error)), hook.testCaseId);
				});
			}
		}
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		if (this._autoConnect) {
			await this.establishConnection(this._connectParams);
		}
	}

	private async establishConnection(connectParams?: unknown): Promise<void> {
		// Close existing connection if any (reconnect case)
		await this.closeConnection();
		this._closedByTest = undefined;
		this._ending = undefined;

		this._connection = await this.protocol.createClient({
			targetAddress: this._targetAddress,
			tls: this._tls,
			connectionId: this.connectionId,
			connectParams,
		});

		this.setupConnectionHandlers(this._connection);
	}

	/** Close the current connection, if any, on behalf of the test. */
	private async closeConnection(): Promise<void> {
		if (!this._connection) return;

		const connection = this._connection;
		this._closedByTest = { connection, testCaseIds: new Set(this._testCaseIds) };
		this._connection = undefined;
		await connection.close();
	}

	private setupConnectionHandlers(connection: IAsyncClientAdapter): void {
		connection.onMessage((message) => {
			this.handleIncomingEvent(message);
		});

		connection.onError((error) => {
			this.trackUnhandledError(error);
		});

		connection.onClose((reason = {}) => {
			this.handleConnectionClosed(connection, reason);
		});
	}

	protected async doStop(): Promise<void> {
		await this.closeConnection();
		this.clearHooks();
	}
}
