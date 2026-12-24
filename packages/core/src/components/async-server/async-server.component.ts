/**
 * AsyncServer Component - Async server for mock/proxy modes (WebSocket, TCP, gRPC streams).
 *
 * Modes:
 * - Mock: No targetAddress - generates responses via handlers
 * - Proxy: With targetAddress - forwards to target, can intercept/transform
 *
 * Message handling modes:
 * - onMessage (non-strict): Works regardless of timing
 * - waitMessage (strict): Error if message arrives before step starts
 *
 * Key features:
 * - Connection tracking via _connections Map
 * - Proxy connection pairs with ready Promise for backend connection
 * - Same connectionId propagated through proxy chain
 * - Default proxy behavior: forward as-is when no hook
 */

import { checkAddress, checkTls, required } from "../../errors/checks";
import { TesturioError } from "../../errors/testurio-error";
import type {
	Address,
	AsyncValidationOptions,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncProtocol,
	IAsyncServerAdapter,
	Message,
	TlsConfig,
} from "../../protocols/base";
import { createDeferred, type Deferred, toError } from "../../utils";
import type { AsyncSchemaInput, SchemaLike } from "../../validation";
import { ValidationError } from "../../validation";
import type { ComponentAddresses, ComponentRole, ITestCaseContext } from "../base/base.types";
import { sleep, stampMetadata } from "../base/base.utils";
import {
	checkAddressOrFunction,
	checkComponentOptions,
	checkedLater,
	protocolCheck,
	switchesCheck,
} from "../base/component-options";
import type { HookDecision, StepContext } from "../base/dispatch.types";
import { endingKey } from "../base/ending";
import type { Hook } from "../base/hook.types";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import { callUser } from "../base/user-function";
import { AsyncServerStepBuilder } from "./async-server.step-builder";
import type { ServerHandlerContext } from "./async-server.types";

interface IncomingMessage {
	type: string;
	payload: unknown;
}

/**
 * Connection pair for proxy mode.
 * Links client connection to backend connection.
 */
interface ConnectionPair {
	client: IAsyncClientAdapter;
	backend: IAsyncClientAdapter | undefined;
	ready: Deferred<void>;
	/** Events of the backend that are still handled; the end of the connection waits for them */
	events: Set<Promise<void>>;
}

/**
 * Where a proxy connects to: one address, or a choice for each client connection.
 * The function receives the protocol context of the connection (as the matcher of
 * onConnection() does; undefined for WebSocket and TCP). A `DisconnectReason` instead of an address refuses the connection.
 */
export type ProxyTarget = Address | ((context: unknown) => ProxyRoute | Promise<ProxyRoute>);

export type ProxyRoute = Address | DisconnectReason;

export interface AsyncServerOptions<P extends IAsyncProtocol = IAsyncProtocol> {
	protocol: P;
	listenAddress: Address;
	/** Set for a proxy: the address of the backend, or a function that chooses it */
	targetAddress?: ProxyTarget;
	tls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: AsyncValidationOptions;
}

/** The message with the payload that the handlers made of it */
function changedMessage({ type, payload }: Message, result: HookDecision<unknown>): Message {
	return { type, payload: result.decision === "forward" ? result.message : payload };
}

export class AsyncServer<P extends IAsyncProtocol = IAsyncProtocol> extends ServiceComponent<
	P,
	AsyncServerStepBuilder<P>
> {
	private readonly _listenAddress: Address;
	private readonly _targetAddress?: ProxyTarget;
	private _settledEndings: string[] = [];
	private readonly _tls?: TlsConfig;
	private readonly _schema?: AsyncSchemaInput;
	private readonly _validation?: AsyncValidationOptions;
	private _serverAdapter?: IAsyncServerAdapter;

	/** All client connections (mock and proxy modes) */
	private _connections: Map<string, IAsyncClientAdapter> = new Map();

	/** Connection pairs for proxy mode (clientConnId -> pair) */
	private _connectionPairs: Map<string, ConnectionPair> = new Map();

	/** Link ID mapping: linkId → connectionId */
	private _linkToConnection: Map<string, string> = new Map();

	/** Reverse link mapping: connectionId → linkId */
	private _connectionToLink: Map<string, string> = new Map();

	/** Disconnect handlers: linkId → handler */
	private _disconnectHandlers: Map<string, { handler: () => void; testCaseId?: string }> = new Map();

	/** Consumed onConnection hooks (step IDs that have already linked) */
	private _consumedConnectionHooks: Set<string> = new Set();

	readonly role: ComponentRole;

	constructor(name: string, options: AsyncServerOptions<P>) {
		checkComponentOptions(new.target.name, name, options, {
			protocol: protocolCheck("async", "createServer"),
			listenAddress: required(checkAddress),
			targetAddress: checkAddressOrFunction,
			tls: checkedLater,
			validation: switchesCheck("validateMessages", "validateEvents"),
		});
		super(name, options.protocol);
		this.role = options.targetAddress ? "proxy" : "server";
		this._listenAddress = options.listenAddress;
		this._targetAddress = options.targetAddress;
		this._tls = checkTls(options.tls, { ...this.place(), server: true });
		this._schema = options.protocol.schema as AsyncSchemaInput | undefined;
		this._validation = options.validation;
	}

	static create<P extends IAsyncProtocol>(name: string, options: AsyncServerOptions<P>): AsyncServer<P> {
		return new AsyncServer<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): AsyncServerStepBuilder<P> {
		return new AsyncServerStepBuilder<P>(context, this);
	}

	get isProxy(): boolean {
		return this._targetAddress !== undefined;
	}

	/** A target that a function chooses for each connection is not known here */
	getAddresses(): ComponentAddresses {
		const target = typeof this._targetAddress === "function" ? undefined : this._targetAddress;
		return { listen: this._listenAddress, target };
	}

	get validationOptions(): AsyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const withPending =
			step.type === "waitMessage" ||
			step.type === "waitConnection" ||
			step.type === "waitDisconnect" ||
			step.type === "waitEvent";
		return super.registerHook(step, withPending);
	}

	// =========================================================================
	// Link Management
	// =========================================================================

	/**
	 * Link a connection to a string identifier.
	 * Called by link() handler execution.
	 */
	linkConnection(connectionId: string, linkId: string): void {
		this._linkToConnection.set(linkId, connectionId);
		this._connectionToLink.set(connectionId, linkId);
	}

	/**
	 * Get connectionId for a link ID.
	 */
	getConnectionId(linkId: string): string | undefined {
		return this._linkToConnection.get(linkId);
	}

	/**
	 * Get link ID for a connectionId.
	 */
	getLinkId(connectionId: string): string | undefined {
		return this._connectionToLink.get(connectionId);
	}

	/**
	 * Register a disconnect handler for a linked connection.
	 */
	registerDisconnectHandler(linkId: string, handler: () => void, testCaseId?: string): void {
		this._disconnectHandlers.set(linkId, { handler, testCaseId });
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		switch (step.type) {
			case "onMessage":
			case "onEvent":
			case "onConnection":
			case "onDisconnect":
				// Hook steps are no-op - triggered by incoming messages/events/connections
				break;
			case "onBackendDisconnect":
				if (!this.isProxy) throw new Error(`onBackendDisconnect() needs a proxy: ${this.name} has no targetAddress`);
				break;
			case "waitMessage":
				return this.executeWaitMessage(step, context);
			case "waitConnection":
				return this.executeWaitConnection(step, context);
			case "waitDisconnect":
				return this.executeWaitDisconnect(step, context);
			case "waitEvent":
				return this.executeWaitEvent(step, context);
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

	private async executeWaitMessage(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			messageType: string;
			matcher?: (payload: unknown) => boolean;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.hookOf(step);

		// Strict ordering check — only when no matcher is provided.
		// With a matcher, pre-resolved hooks are expected (batch send + filtered wait pattern).
		if (hook.resolved && !params.matcher) {
			throw new Error(
				`Strict ordering violation: Message arrived before waitMessage started. ` +
					`Step: ${step.id}, messageType: ${params.messageType}. ` +
					`Use onMessage() if ordering doesn't matter, or add a matcher for filtered wait.`
			);
		}

		try {
			// Wait for handleIncomingMessage to resolve (after executing handlers).
			// Metadata was already stamped on the step inside handleIncomingMessage.
			await this.awaitHook(hook, timeout, context);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	private async executeWaitConnection(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			linkId: string;
			matcher?: (protocolContext: unknown) => boolean;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.hookOf(step);

		// Strict ordering check for waitConnection
		if (hook.resolved) {
			throw new Error(
				`Strict ordering violation: Connection arrived before waitConnection started. ` +
					`Step: ${step.id}, linkId: ${params.linkId}. ` +
					`Use onConnection() if ordering doesn't matter.`
			);
		}

		try {
			// Wait for handleNewConnection to resolve (after linking)
			await this.awaitHook(hook, timeout, context);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	private async executeWaitDisconnect(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			linkId: string;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.hookOf(step);

		// Strict ordering check for waitDisconnect
		if (hook.resolved) {
			throw new Error(
				`Strict ordering violation: Disconnect happened before waitDisconnect started. ` +
					`Step: ${step.id}, linkId: ${params.linkId}. ` +
					`Use onDisconnect() if ordering doesn't matter.`
			);
		}

		try {
			// Wait for disconnect handler to resolve
			await this.awaitHook(hook, timeout, context);

			// Execute handlers (e.g., assert)
			await this.executeHandlers(step, undefined);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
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
			throw new Error(
				`Strict ordering violation: Event arrived before waitEvent started. ` +
					`Step: ${step.id}, eventType: ${params.eventType}. ` +
					`Use onEvent() if ordering doesn't matter, or add a matcher for filtered wait.`
			);
		}

		try {
			await this.awaitHook(hook, timeout, context);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	private async executeSendEvent(step: Step): Promise<void> {
		const params = step.params as {
			linkId: string;
			eventType: string;
			payload: ValueOrFactory<unknown>;
		};

		const payload = await this.resolve(step, params.payload);
		stampMetadata(step, { message: payload });

		// Auto-validate outgoing event
		if (this._validation?.validateEvents !== false) {
			this.autoValidate(params.eventType, "serverMessage", payload);
		}

		const message: Message = {
			type: params.eventType,
			payload,
		};

		// Resolve linkId to connectionId
		const connectionId = this.getConnectionId(params.linkId);
		if (!connectionId) {
			throw new Error(`Link ID "${params.linkId}" is not linked to any connection`);
		}

		const connection = this._connections.get(connectionId);
		if (!connection) {
			throw new Error(`Connection for link ID "${params.linkId}" not found`);
		}
		await connection.send(message);
	}

	private async executeBroadcast(step: Step): Promise<void> {
		const params = step.params as {
			eventType: string;
			payload: ValueOrFactory<unknown>;
		};

		const payload = await this.resolve(step, params.payload);
		stampMetadata(step, { message: payload });

		// Auto-validate outgoing broadcast
		if (this._validation?.validateEvents !== false) {
			this.autoValidate(params.eventType, "serverMessage", payload);
		}

		const message: Message = {
			type: params.eventType,
			payload,
		};

		// Send to all connections
		const sendPromises: Promise<void>[] = [];
		for (const connection of this._connections.values()) {
			sendPromises.push(connection.send(message));
		}
		await Promise.all(sendPromises);
	}

	private async executeDisconnect(step: Step): Promise<void> {
		const params = step.params as { linkId: string; reason?: DisconnectReason };

		const connectionId = this.getConnectionId(params.linkId);
		if (!connectionId) {
			throw new Error(`Link ID "${params.linkId}" is not linked to any connection`);
		}

		const connection = this._connections.get(connectionId);
		if (connection) {
			// Close triggers onClose handler which handles cleanup and disconnect callbacks
			this.noteSettledEnding(params.reason);
			await connection.close(params.reason);
		}
	}

	// =========================================================================
	// Message Handling
	// =========================================================================

	/**
	 * Handle incoming message from client.
	 * Called by connection.onMessage callback.
	 */
	private async handleIncomingMessage(message: Message, connection: IAsyncClientAdapter): Promise<void> {
		// Auto-validate incoming client message
		if (this._validation?.validateMessages !== false) {
			this.autoValidate(message.type, "clientMessage", message.payload);
		}

		const incomingMessage: IncomingMessage = {
			type: message.type,
			payload: message.payload,
		};

		// Use connection-aware hook matching to support connectionId filtering
		const hook = this.findMatchingHookWithConnection(incomingMessage, connection.id);

		// Default proxy behavior: forward as-is when no hook
		if (!hook && this.isProxy) {
			await this.forwardMessageToBackend(message, connection.id);
			return;
		}

		if (!hook) {
			this.noteUnmatched(message.type);
			return;
		}

		const step = hook.step;
		if (!step) {
			return;
		}

		const isWaitStep = step.type === "waitMessage";
		const context: ServerHandlerContext = { connectionId: connection.id };

		// Stamp incoming message payload before handlers run so it's visible
		// even if a handler throws.
		stampMetadata(step, { message: message.payload });

		try {
			const result = await this.executeHandlers(step, message.payload, context);

			// If linkId param is set, link the connection
			const params = step.params as { linkId?: string } | undefined;
			if (params?.linkId) {
				this.linkConnection(connection.id, params.linkId);
			}

			// Notify wait step that handling is complete
			if (isWaitStep) {
				this.resolveHook(hook, undefined);
			}

			if (result.decision === "drop") {
				return;
			}

			// In proxy mode, forward to backend if proxy() handler was used
			if (this.isProxy && this.hasProxyHandler(step)) {
				await this.forwardMessageToBackend(changedMessage(message, result), connection.id);
			}
		} catch (error) {
			// Notify wait step of error
			if (isWaitStep) {
				this.rejectHook(hook, toError(error));
			}
			this.trackUnhandledError(toError(error), hook.testCaseId);
		}
	}

	/**
	 * Handle event from backend (proxy mode).
	 * Called by backend connection.onMessage callback.
	 */
	private async handleBackendEvent(message: Message, clientConnectionId: string): Promise<void> {
		const eventMessage: IncomingMessage = {
			type: message.type,
			payload: message.payload,
		};

		// Use connection-aware hook matching to support connectionId filtering
		const hook = this.findMatchingHookWithConnection(eventMessage, clientConnectionId);

		// Get the client connection
		const pair = this._connectionPairs.get(clientConnectionId);
		if (!pair) {
			return;
		}

		// Default proxy behavior: forward as-is when no hook
		if (!hook) {
			await pair.client.send(message);
			return;
		}

		const step = hook.step;
		if (!step) {
			await pair.client.send(message);
			return;
		}

		const isWaitStep = step.type === "waitEvent";
		const context: ServerHandlerContext = { connectionId: clientConnectionId };

		try {
			const result = await this.executeHandlers(step, message.payload, context);

			// Notify wait step that handling is complete
			if (isWaitStep) {
				this.resolveHook(hook, undefined);
			}

			if (result.decision === "drop") {
				return;
			}

			// Forward transformed event to client
			await pair.client.send(changedMessage(message, result));
		} catch (error) {
			// Notify wait step of error
			if (isWaitStep) {
				this.rejectHook(hook, toError(error));
			}
			this.trackUnhandledError(toError(error), hook.testCaseId);
		}
	}

	/**
	 * Forward message to backend (proxy mode).
	 * Waits for backend connection to be ready before forwarding.
	 */
	private async forwardMessageToBackend(message: Message, clientConnectionId: string): Promise<void> {
		const pair = this._connectionPairs.get(clientConnectionId);
		if (!pair) {
			throw new Error(`No connection pair found for ${clientConnectionId}`);
		}

		// Wait for backend connection to be ready
		await pair.ready.promise;

		// Forward message (backend is guaranteed to be set after ready resolves)
		if (!pair.backend) {
			throw new Error(`Backend connection not available for ${clientConnectionId}`);
		}
		await pair.backend.send(message);
	}

	/**
	 * Check if step has a proxy() handler.
	 */
	private hasProxyHandler(step: Step): boolean {
		return step.handlers.some((h) => h.type === "proxy");
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	/**
	 * Find matching hook with linkId filtering.
	 * If a hook specifies linkId, only messages from that linked connection will match.
	 */
	private findMatchingHookWithConnection(
		message: unknown,
		connectionId: string
	): ReturnType<typeof this.findMatchingHook> {
		for (const hook of this.hooks) {
			if (hook.resolved) continue;
			// Check linkId filter if specified in step params
			const params = hook.step?.params as { linkId?: string } | undefined;
			if (params?.linkId) {
				// Get the connectionId for this linkId
				const linkedConnId = this.getConnectionId(params.linkId);

				if (linkedConnId !== connectionId) {
					// Skip this hook - linkId doesn't match this connection
					continue;
				}
			}

			if (this.matches(hook, message)) {
				hook.callCount = (hook.callCount ?? 0) + 1;
				return hook;
			}
		}
		return null;
	}

	/**
	 * Find hooks of a specific type (for connection hooks).
	 */
	private findHooksByType(stepType: string): ReturnType<typeof this.findMatchingHook>[] {
		const matches: ReturnType<typeof this.findMatchingHook>[] = [];
		for (const hook of this.hooks) {
			if (hook.step?.type === stepType) {
				matches.push(hook);
			}
		}
		return matches;
	}

	/**
	 * Execute connection hook handlers.
	 * Used for onConnection and onDisconnect hooks.
	 *
	 * @param stepType - "onConnection" or "onDisconnect"
	 * @param connectionId - Internal connection ID (for linking)
	 * @param protocolContext - Protocol-specific context (passed to matchers/handlers)
	 */
	private async executeConnectionHooks(
		stepType: string,
		connectionId: string,
		protocolContext: unknown
	): Promise<void> {
		const hooks = this.findHooksByType(stepType);

		for (const hook of hooks) {
			if (!hook?.step) continue;

			const stepId = hook.step.id;

			// For onConnection hooks, skip if already consumed (order-based linking)
			if (stepType === "onConnection" && this._consumedConnectionHooks.has(stepId)) {
				continue;
			}

			// Check matcher if specified (receives only protocol context)
			const params = hook.step.params as { matcher?: (ctx: unknown) => boolean; linkId?: string } | undefined;
			if (params?.matcher && !this.acceptedBy(hook, params.matcher, protocolContext)) {
				continue;
			}

			// If linkId param is set (for onConnection), link the connection and mark as consumed
			if (params?.linkId && stepType === "onConnection") {
				this.linkConnection(connectionId, params.linkId);
				this._consumedConnectionHooks.add(stepId);
				hook.callCount = (hook.callCount ?? 0) + 1;
				return; // Only one onConnection hook per connection
			}
		}
	}

	/**
	 * Handle waitConnection steps when a new connection arrives.
	 * Finds matching waitConnection steps and resolves their pending promises.
	 */
	private handleWaitConnectionSteps(connectionId: string, protocolContext: unknown): void {
		const hooks = this.findHooksByType("waitConnection");

		for (const hook of hooks) {
			if (!hook?.step) continue;

			const stepId = hook.step.id;

			// Skip if already consumed (only one connection per waitConnection)
			if (this._consumedConnectionHooks.has(stepId)) {
				continue;
			}

			// Skip if already resolved
			if (hook.resolved) {
				continue;
			}

			// Check matcher if specified
			const params = hook.step.params as {
				linkId: string;
				matcher?: (ctx: unknown) => boolean;
			};

			if (params.matcher && !this.acceptedBy(hook, params.matcher, protocolContext)) {
				continue;
			}

			// Link the connection
			this.linkConnection(connectionId, params.linkId);
			this._consumedConnectionHooks.add(stepId);

			// Resolve the hook (strict ordering check happens in executeWaitConnection)
			this.resolveHook(hook, undefined);
			return; // Only one waitConnection per connection
		}
	}

	/**
	 * Handle waitDisconnect steps when a linked connection disconnects.
	 * Finds matching waitDisconnect steps and resolves their pending promises.
	 */
	private handleWaitDisconnectSteps(linkId: string): void {
		const hooks = this.findHooksByType("waitDisconnect");

		for (const hook of hooks) {
			if (!hook?.step) continue;

			const params = hook.step.params as { linkId: string };

			// Check if this waitDisconnect is for this linkId
			if (params.linkId !== linkId) {
				continue;
			}

			// Skip if already resolved
			if (hook.resolved) {
				continue;
			}

			// Resolve the hook (strict ordering check happens in executeWaitDisconnect)
			this.resolveHook(hook, undefined);
			return; // Only one waitDisconnect per linkId
		}
	}

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		if (
			step.type !== "onMessage" &&
			step.type !== "waitMessage" &&
			step.type !== "onEvent" &&
			step.type !== "waitEvent"
		) {
			return () => false;
		}

		const params = step.params as {
			messageType?: string;
			eventType?: string;
			matcher?: (payload: unknown) => boolean;
		};
		const targetType = params.messageType ?? params.eventType ?? "";

		return (message: unknown): boolean => {
			const msg = message as IncomingMessage;
			// First check type match
			if (msg.type !== targetType) {
				return false;
			}
			// Then check matcher if provided
			return !params.matcher || params.matcher(msg.payload);
		};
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
	// Handler Execution
	// =========================================================================

	protected async executeHandler<TContext = unknown>(
		handler: Handler,
		step: Step,
		payload: unknown,
		context?: TContext
	): Promise<unknown> {
		const params = handler.params as Record<string, unknown>;
		const serverContext = context as ServerHandlerContext | undefined;

		switch (handler.type) {
			case "mockEvent": {
				// Send event to the triggering connection (not broadcast)
				const eventType = params.eventType as string;
				const eventHandler = params.handler as (p: unknown) => unknown | Promise<unknown>;
				const eventPayload = await this.callUser(step, "mockEvent", () => eventHandler(payload));

				// Auto-validate outgoing mock event
				if (this._validation?.validateEvents !== false) {
					this.autoValidate(eventType, "serverMessage", eventPayload);
				}

				if (serverContext?.connectionId) {
					const connection = this._connections.get(serverContext.connectionId);
					if (connection) {
						await connection.send({
							type: eventType,
							payload: eventPayload,
						});
					}
				}

				return undefined;
			}

			case "link": {
				// Link the connection to a string identifier
				const linkId = params.linkId as string;
				if (serverContext?.connectionId) {
					this.linkConnection(serverContext.connectionId, linkId);
				}
				return undefined;
			}

			default:
				return this.executeCommonHandler(handler, step, payload);
		}
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		this._serverAdapter = await this.protocol.createServer({
			listenAddress: this._listenAddress,
			tls: this._tls,
		});

		// Set up connection handler
		this._serverAdapter.onConnection((clientConnection) => {
			this.handleNewConnection(clientConnection);
		});
	}

	/**
	 * Handle new client connection.
	 * In proxy mode, also establishes backend connection.
	 */
	private handleNewConnection(clientConnection: IAsyncClientAdapter): void {
		const connectionId = clientConnection.id;

		// Store client connection
		this._connections.set(connectionId, clientConnection);

		// Protocol context comes directly from adapter (not wrapped)
		const protocolContext = clientConnection.context;

		// Execute onConnection hooks with protocol context
		this.executeConnectionHooks("onConnection", connectionId, protocolContext).catch((error) => {
			this.trackUnhandledError(toError(error));
		});

		// Check for waitConnection steps and resolve matching ones
		this.handleWaitConnectionSteps(connectionId, protocolContext);

		// Set up message handler
		clientConnection.onMessage((message) => {
			this.handleIncomingMessage(message, clientConnection).catch((error) => {
				this.trackUnhandledError(toError(error));
			});
		});

		// Set up close handler
		clientConnection.onClose(() => {
			// Execute onDisconnect hooks before cleanup
			this.executeConnectionHooks("onDisconnect", connectionId, protocolContext).catch((error) => {
				this.trackUnhandledError(toError(error));
			});

			// Call registered disconnect handler if this connection is linked
			const linkId = this.getLinkId(connectionId);
			if (linkId) {
				// Check for waitDisconnect steps and resolve matching ones
				this.handleWaitDisconnectSteps(linkId);

				const registered = this._disconnectHandlers.get(linkId);
				if (registered) {
					const { handler, testCaseId } = registered;
					const place = { component: this.name, componentType: this.kind, function: `onDisconnect("${linkId}")` };
					callUser(handler, place).catch((error) => this.trackUnhandledError(toError(error), testCaseId));
					this._disconnectHandlers.delete(linkId);
				}
				// Clean up link mappings
				this._linkToConnection.delete(linkId);
				this._connectionToLink.delete(connectionId);
			}

			this._connections.delete(connectionId);

			// In proxy mode, close backend connection
			const pair = this._connectionPairs.get(connectionId);
			if (pair) {
				pair.backend?.close().catch(() => {});
				this._connectionPairs.delete(connectionId);
			}
		});

		// Set up error handler
		clientConnection.onError((error) => {
			this.trackUnhandledError(error);
		});

		// In proxy mode, establish backend connection
		if (this.isProxy && this._targetAddress) {
			this.establishBackendConnection(clientConnection, this._targetAddress);
		}
	}

	/**
	 * Establish backend connection for proxy mode.
	 * Uses the same connectionId as the client connection.
	 */
	private establishBackendConnection(clientConnection: IAsyncClientAdapter, target: ProxyTarget): void {
		const connectionId = clientConnection.id;
		const ready = createDeferred<void>();
		// Told by the catch below also when no message of the client waits for the backend
		ready.promise.catch(() => {});

		// Create connection pair with pending ready state
		const pair: ConnectionPair = {
			client: clientConnection,
			backend: undefined,
			ready,
			events: new Set(),
		};
		this._connectionPairs.set(connectionId, pair);

		// Start backend connection (async)
		this.connectToTarget(clientConnection, target)
			.then((backendConnection) => {
				if (!backendConnection) return;

				// The client left in the meantime
				if (!this._connectionPairs.has(connectionId)) {
					backendConnection.close().catch(() => {});
					return;
				}
				pair.backend = backendConnection;

				// Set up backend message handler
				backendConnection.onMessage((message) => {
					const handled = this.handleBackendEvent(message, connectionId)
						.catch((error) => {
							this.trackUnhandledError(toError(error));
						})
						.finally(() => pair.events.delete(handled));
					pair.events.add(handled);
				});

				// Set up backend close handler
				backendConnection.onClose((reason) => {
					// A failure, unless onBackendDisconnect() or a disconnect hook of the client expects it
					if (reason?.error && this.expectsBackendEnding(reason)) {
						this.noteSettledEnding(reason);
					} else if (reason?.error) {
						const ending = endingKey(this._listenAddress, reason);
						this.unhandledErrors.push({ error: reason.error, ending });
					}

					// Backend closed - close client connection in the same way
					Promise.all(pair.events)
						.then(() => clientConnection.close(reason))
						.catch(() => {});
					this._connections.delete(connectionId);
					this._connectionPairs.delete(connectionId);
				});

				// Set up backend error handler
				backendConnection.onError((error) => {
					this.trackUnhandledError(error);
				});

				// Mark backend as ready
				ready.resolve();
			})
			.catch((error) => {
				// Backend connection failed
				ready.reject(error);
				// The client is told what the user threw, not where in the test
				const told = error instanceof TesturioError && error.code === "ERR_HANDLER_THREW" ? error.cause : error;
				clientConnection.close({ error: toError(told) }).catch(() => {});
				this._connections.delete(connectionId);
				this._connectionPairs.delete(connectionId);
				this.trackUnhandledError(toError(error));
			});
	}

	private expectsBackendEnding(reason: DisconnectReason): boolean {
		return this.findHooksByType("onBackendDisconnect").some((hook) => {
			if (!hook) return false;
			const { matcher } = hook.step.params as { matcher?: (reason: DisconnectReason) => boolean };
			return !matcher || this.acceptedBy(hook, matcher, reason);
		});
	}

	/** The client may expect it too, but there is no failure for it: it must not excuse another error of the backend. */
	private noteSettledEnding(reason?: DisconnectReason): void {
		if (this.isProxy && reason?.code) this._settledEndings.push(endingKey(this._listenAddress, reason));
	}

	/** @internal */
	getSettledEndings(): ReadonlyArray<string> {
		return this._settledEndings;
	}

	clearUnhandledErrors(testCaseId?: string): void {
		super.clearUnhandledErrors(testCaseId);
		this._settledEndings = [];
	}

	/** Open the proxy's own connection; undefined when the route refuses the client. */
	private async connectToTarget(
		clientConnection: IAsyncClientAdapter,
		target: ProxyTarget
	): Promise<IAsyncClientAdapter | undefined> {
		const route =
			typeof target === "function"
				? await callUser(() => target(clientConnection.context), {
						component: this.name,
						componentType: this.kind,
						function: "targetAddress",
					})
				: target;

		if (!("host" in route)) {
			this._connectionPairs.delete(clientConnection.id);
			this.noteSettledEnding(route);
			await clientConnection.close(route);
			return undefined;
		}

		return this.protocol.createClient({
			targetAddress: route,
			tls: this._tls,
			connectionId: clientConnection.id, // Use same ID for consistent chain
			connectParams: clientConnection.forwardParams,
		});
	}

	protected async doStop(): Promise<void> {
		// Close all client connections (triggers onClose which closes backend connections)
		for (const connection of this._connections.values()) {
			await connection.close().catch(() => {});
		}

		// Allow time for async disconnect events to propagate before clearing state
		await sleep(10);

		this._connections.clear();
		this._connectionPairs.clear();
		this._linkToConnection.clear();
		this._connectionToLink.clear();
		this._disconnectHandlers.clear();
		this._consumedConnectionHooks.clear();

		if (this._serverAdapter) {
			await this._serverAdapter.stop();
			this._serverAdapter = undefined;
		}

		this.clearHooks();
	}
}
