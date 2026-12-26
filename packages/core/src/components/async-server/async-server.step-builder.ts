/**
 * Async Server Step Builder
 *
 * Builder for async server operations (WebSocket, TCP, gRPC streams).
 * Implements the declarative sequential pattern for message/event handling.
 *
 * Message handling methods:
 * - onMessage(): Non-strict - works regardless of timing
 * - waitMessage(): Strict - must be waiting when message arrives
 *
 * Event sending methods:
 * - sendEvent(): Send to specific connection
 * - broadcast(): Send to all connections
 *
 * Proxy mode:
 * - onEvent(): Handle events from backend before forwarding to client
 *
 * Per design:
 * - Contains NO logic, only step registration
 * - All execution logic is in the Component
 */

import type {
	AsyncClientMessageType,
	AsyncServerMessageType,
	DisconnectReason,
	IAsyncProtocol,
} from "../../protocols/base";
import type { ValueOrFactory } from "../base/step.types";
import { BaseStepBuilder } from "../base/step-builder";
import type { AsyncServer } from "./async-server.component";
import { AsyncServerHookBuilder } from "./async-server.hook-builder";
import type { ExtractEventPayload, ExtractMessagePayload } from "./async-server.types";

/**
 * Async Server Step Builder
 *
 * Provides declarative API for async message/event flows.
 * All methods register steps - no execution logic here.
 *
 * @template P - Protocol type (IAsyncProtocol) - contains message definitions
 */
export class AsyncServerStepBuilder<P extends IAsyncProtocol = IAsyncProtocol> extends BaseStepBuilder {
	/**
	 * Link a connection when it connects.
	 *
	 * @param linkId - The string identifier to link this connection to
	 * @param options.matcher - Optional filter by protocol context (metadata, headers, etc.)
	 *
	 * @example
	 * ```typescript
	 * // Link first connection (order-based)
	 * srv.onConnection("client1");
	 *
	 * // Link with matcher (protocol-specific context)
	 * srv.onConnection("local", {
	 *   matcher: (context) => (context as TcpConnectionContext).remoteAddress === "127.0.0.1",
	 * });
	 * ```
	 */
	onConnection(
		linkId: string,
		options?: {
			matcher?: (protocolContext: unknown) => boolean;
		}
	): void {
		const check = this.argumentsOf("onConnection");
		check.name("linkId", linkId);
		check.hookOptions(options);
		this.registerStep({
			type: "onConnection",
			description: `Link connection to ${linkId}`,
			params: {
				linkId,
				matcher: options?.matcher,
			},
			handlers: [],
			mode: "hook",
		});
	}

	/**
	 * Wait for a client to connect (STRICT).
	 *
	 * Must be waiting when connection arrives - error if connection arrives before step starts.
	 * Links the connection to the specified linkId when it arrives.
	 *
	 * @param linkId - The string identifier to link this connection to
	 * @param options.matcher - Optional filter by protocol context (metadata, headers, etc.)
	 *
	 * @example
	 * ```typescript
	 * // Wait for first connection (strict ordering)
	 * srv.waitConnection("client1").timeout(2000);
	 *
	 * // Wait with matcher
	 * srv.waitConnection("admin", { matcher: (ctx) => ctx.path === "/admin" }).timeout(2000);
	 * ```
	 */
	waitConnection(
		linkId: string,
		options?: {
			matcher?: (protocolContext: unknown) => boolean;
		}
	): AsyncServerHookBuilder<unknown> {
		const check = this.argumentsOf("waitConnection");
		check.name("linkId", linkId);
		check.hookOptions(options);
		return this.registerStep(
			{
				type: "waitConnection",
				description: `Wait for connection ${linkId}`,
				params: {
					linkId,
					matcher: options?.matcher,
				},
				handlers: [],
				mode: "wait",
			},
			AsyncServerHookBuilder<unknown>
		);
	}

	/**
	 * Register a handler that fires when a linked connection disconnects.
	 *
	 * @param linkId - The link ID to monitor for disconnect
	 * @param handler - Callback when the linked connection closes
	 *
	 * @example
	 * ```typescript
	 * srv.onConnection("client1");
	 * srv.onDisconnect("client1", () => {
	 *   console.log("client1 disconnected");
	 * });
	 * ```
	 */
	onDisconnect(linkId: string, handler: () => void): void {
		const check = this.argumentsOf("onDisconnect");
		check.name("linkId", linkId);
		check.callback("handler", handler);
		this.registerStep({
			type: "onDisconnect",
			description: `Handle disconnect ${linkId}`,
			params: { linkId },
			handlers: [{ type: "onDisconnect", params: { handler } }],
			mode: "hook",
		});
	}

	/**
	 * Expect that the backend of a proxy ends connections with an error (NON-STRICT).
	 *
	 * Without it, such an ending fails the test case, unless a disconnect hook of an AsyncClient
	 * behind the proxy expects it. The client of the proxy sees the ending in both cases.
	 * Covers any number of endings, and does not fail when none comes.
	 *
	 * @param options.matcher - Expect only an ending with this reason
	 *
	 * @example
	 * ```typescript
	 * // The program under test is the client; the backend may refuse it
	 * proxy.onBackendDisconnect({ matcher: ({ code }) => code === status.UNAVAILABLE });
	 * ```
	 */
	onBackendDisconnect(options?: { matcher?: (reason: DisconnectReason) => boolean }): void {
		const check = this.argumentsOf("onBackendDisconnect");
		check.hookOptions(options);
		if (!(this.component as AsyncServer<P>).isProxy) {
			throw check.invalid("targetAddress", "set for the server", undefined, "this step needs a proxy.");
		}
		this.registerStep({
			type: "onBackendDisconnect",
			description: "Expect the backend to end connections",
			params: { matcher: options?.matcher },
			handlers: [],
			mode: "hook",
		});
	}

	/**
	 * Wait for a linked connection to disconnect (STRICT).
	 *
	 * Must be waiting when disconnect happens - error if disconnect happens before step starts.
	 *
	 * @param linkId - The link ID to wait for disconnect
	 *
	 * @example
	 * ```typescript
	 * srv.onConnection("client");
	 * // ... client connects and does work ...
	 * srv.disconnect("client");
	 * srv.waitDisconnect("client").timeout(1000);
	 * ```
	 */
	waitDisconnect(linkId: string): AsyncServerHookBuilder<void> {
		this.argumentsOf("waitDisconnect").name("linkId", linkId);
		return this.registerStep(
			{
				type: "waitDisconnect",
				description: `Wait for disconnect ${linkId}`,
				params: {
					linkId,
				},
				handlers: [],
				mode: "wait",
			},
			AsyncServerHookBuilder<void>
		);
	}

	/**
	 * Handle incoming message from client (NON-STRICT).
	 *
	 * Flexible timing - works regardless of whether message arrives before or after step starts.
	 * Use this when step order might vary, or testing scenarios where timing is unpredictable.
	 *
	 * @param messageType - Message type to match
	 * @param options.linkId - Filter to only handle messages from this linked connection
	 * @param options.matcher - Filter by payload content
	 */
	onMessage<K extends AsyncClientMessageType<P>, TPayload = ExtractMessagePayload<P, K>>(
		messageType: K,
		options?: { linkId?: string; matcher?: (payload: TPayload) => boolean }
	): AsyncServerHookBuilder<TPayload> {
		const check = this.argumentsOf("onMessage");
		check.name("messageType", messageType);
		check.hookOptions(options, ["matcher", "linkId"]);
		return this.registerStep(
			{
				type: "onMessage",
				description: `Handle message ${messageType}`,
				params: {
					messageType,
					linkId: options?.linkId,
					matcher: options?.matcher,
				},
				handlers: [],
				mode: "hook",
			},
			AsyncServerHookBuilder<TPayload>
		);
	}

	/**
	 * Wait for incoming message from client (STRICT).
	 *
	 * Must be waiting when message arrives - error if message arrives before step starts.
	 * Use this when you want strict ordering enforced, fail-fast if test logic is wrong.
	 *
	 * @param messageType - Message type to match
	 * @param options.linkId - Filter to only match messages from this linked connection
	 * @param options.matcher - Filter by payload content
	 */
	waitMessage<K extends AsyncClientMessageType<P>, TPayload = ExtractMessagePayload<P, K>>(
		messageType: K,
		options?: { linkId?: string; matcher?: (payload: TPayload) => boolean }
	): AsyncServerHookBuilder<TPayload> {
		const check = this.argumentsOf("waitMessage");
		check.name("messageType", messageType);
		check.hookOptions(options, ["matcher", "linkId"]);
		return this.registerStep(
			{
				type: "waitMessage",
				description: `Wait for message ${messageType}`,
				params: {
					messageType,
					linkId: options?.linkId,
					matcher: options?.matcher,
				},
				handlers: [],
				mode: "wait",
			},
			AsyncServerHookBuilder<TPayload>
		);
	}

	/**
	 * Send event to a specific linked connection.
	 *
	 * @param linkId - The link ID to send to (required)
	 * @param eventType - Event type to send
	 * @param payload - Event payload
	 */
	sendEvent<K extends AsyncServerMessageType<P>>(
		linkId: string,
		eventType: K,
		payload: ValueOrFactory<ExtractEventPayload<P, K>>
	): void {
		const check = this.argumentsOf("sendEvent");
		check.name("linkId", linkId);
		check.name("eventType", eventType);
		this.registerStep({
			type: "sendEvent",
			description: `Send event ${eventType} to ${linkId}`,
			params: {
				linkId,
				eventType,
				payload,
			},
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Broadcast event to all client connections (action step).
	 *
	 * @param eventType - Event type to send
	 * @param payload - Event payload
	 */
	broadcast<K extends AsyncServerMessageType<P>>(
		eventType: K,
		payload: ValueOrFactory<ExtractEventPayload<P, K>>
	): void {
		this.argumentsOf("broadcast").name("eventType", eventType);
		this.registerStep({
			type: "broadcast",
			description: `Broadcast event ${eventType}`,
			params: {
				eventType,
				payload,
			},
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Disconnect a specific linked connection.
	 *
	 * @param linkId - The link ID to disconnect
	 * @param reason - What the client shall see, for protocols that can send it
	 *
	 * @example
	 * ```typescript
	 * srv.disconnect("client1", { code: status.UNAVAILABLE, message: "server stops" });
	 * ```
	 */
	disconnect(linkId: string, reason?: DisconnectReason): void {
		this.argumentsOf("disconnect").name("linkId", linkId);
		if (reason) (this.component as AsyncServer<P>).checkDisconnect(reason);
		this.registerStep({
			type: "disconnect",
			description: `Disconnect ${linkId}`,
			params: {
				linkId,
				reason,
			},
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Handle event from backend (PROXY MODE, non-strict).
	 *
	 * Used to intercept/transform events from backend before forwarding to client.
	 * Only applicable when server is in proxy mode (has targetAddress).
	 *
	 * @param eventType - Event type to match
	 */
	onEvent<K extends AsyncServerMessageType<P>, TPayload = ExtractEventPayload<P, K>>(
		eventType: K
	): AsyncServerHookBuilder<TPayload> {
		this.argumentsOf("onEvent").name("eventType", eventType);
		return this.registerStep(
			{
				type: "onEvent",
				description: `Handle backend event ${eventType}`,
				params: {
					eventType,
				},
				handlers: [],
				mode: "hook",
			},
			AsyncServerHookBuilder<TPayload>
		);
	}

	/**
	 * Wait for event from backend (PROXY MODE, STRICT).
	 *
	 * Must be waiting when event arrives - error if event arrives before step starts.
	 * Only applicable when server is in proxy mode (has targetAddress).
	 *
	 * @param eventType - Event type to match
	 * @param options.matcher - Optional filter by payload content
	 */
	waitEvent<K extends AsyncServerMessageType<P>, TPayload = ExtractEventPayload<P, K>>(
		eventType: K,
		options?: { matcher?: (payload: TPayload) => boolean }
	): AsyncServerHookBuilder<TPayload> {
		const check = this.argumentsOf("waitEvent");
		check.name("eventType", eventType);
		check.hookOptions(options);
		return this.registerStep(
			{
				type: "waitEvent",
				description: `Wait for backend event ${eventType}`,
				params: {
					eventType,
					matcher: options?.matcher,
				},
				handlers: [],
				mode: "wait",
			},
			AsyncServerHookBuilder<TPayload>
		);
	}
}
