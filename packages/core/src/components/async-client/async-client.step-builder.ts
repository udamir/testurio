/**
 * Async Client Step Builder
 *
 * Builder for async client operations (WebSocket, TCP, gRPC streams).
 * Implements the declarative sequential pattern:
 *   send() -> onEvent()/waitEvent()
 *
 * Event handling methods:
 * - onEvent(): Handles every event, whenever it arrives
 * - waitEvent(): Needs one event. It can arrive before the step starts, unless the step has strictOrder.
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
	ProtocolConnectParams,
} from "../../protocols/base";
import type { ValueOrFactory } from "../base/step.types";
import { BaseStepBuilder } from "../base/step-builder";
import type { WaitOptions } from "../base/wait-options";
import { AsyncClientHookBuilder } from "./async-client.hook-builder";
import type { ExtractEventPayload, ExtractMessagePayload } from "./async-client.types";

/**
 * Async Client Step Builder
 *
 * Provides declarative API for async message/event flows.
 * All methods register steps - no execution logic here.
 *
 * @template P - Protocol type (IAsyncProtocol) - contains message definitions
 */
export class AsyncClientStepBuilder<P extends IAsyncProtocol = IAsyncProtocol> extends BaseStepBuilder {
	/**
	 * Connect to server (action step).
	 * Use when autoConnect is false (default), or to reconnect after disconnect(). Fails when the client is
	 * connected already. A connection that a test case opened ends with that test case.
	 *
	 * @param paramsOrFactory - Protocol-specific connection params or factory function.
	 *   Static: connect({ headers: { Authorization: 'Bearer token' } })
	 *   Dynamic, also async: connect(() => ({ headers: { Authorization: `Bearer ${token}` } }))
	 *
	 * Type is inferred from the protocol:
	 *   WebSocket → WsConnectParams (headers, query, path, protocols)
	 *   gRPC Stream → GrpcStreamConnectParams (metadata)
	 *   TCP → no params
	 */
	connect(
		paramsOrFactory?: ProtocolConnectParams<P> | (() => ProtocolConnectParams<P> | Promise<ProtocolConnectParams<P>>)
	): void {
		this.registerStep({
			type: "connect",
			description: "Connect",
			params: { connectParams: paramsOrFactory },
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Send a message to server (action step)
	 *
	 * @param messageType - Message type identifier
	 * @param payload - Message payload
	 */
	sendMessage<K extends AsyncClientMessageType<P>>(
		messageType: K,
		payload: ValueOrFactory<ExtractMessagePayload<P, K>>
	): void {
		this.argumentsOf("sendMessage").name("messageType", messageType);
		this.registerStep({
			type: "sendMessage",
			description: `Send ${messageType}`,
			params: {
				messageType,
				payload,
			},
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Disconnect from server (action step)
	 */
	disconnect(): void {
		this.registerStep({
			type: "disconnect",
			description: `Disconnect`,
			params: {},
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Wait for disconnection from server.
	 *
	 * An ending earlier in the test case counts as well. One ending is for one waitDisconnect().
	 *
	 * The handlers receive the reason. Without an assertion every ending is accepted,
	 * also one that the protocol regards as a failure.
	 *
	 * @example
	 * ```typescript
	 * client.sendMessage("Logout", {});
	 * client.waitDisconnect().timeout(1000).assert((reason) => reason.code === status.UNAVAILABLE);
	 * ```
	 *
	 * @param options.matcher - Accept only an ending with this reason
	 * @param options.strictOrder - An ending before the step started is an error
	 */
	waitDisconnect(
		options?: { matcher?: (reason: DisconnectReason) => boolean } & WaitOptions
	): AsyncClientHookBuilder<DisconnectReason> {
		this.argumentsOf("waitDisconnect").hookOptions(options, ["matcher", "strictOrder"]);
		return this.registerStep(
			{
				type: "waitDisconnect",
				description: `Wait for disconnection`,
				params: { matcher: options?.matcher, strictOrder: options?.strictOrder },
				handlers: [],
				mode: "wait",
			},
			AsyncClientHookBuilder<DisconnectReason>
		);
	}

	/**
	 * Handle disconnection from server, whether the connection ends before or after the step starts.
	 * Does not fail when the connection stays open: use waitDisconnect() to require the ending.
	 *
	 * @example
	 * ```typescript
	 * client.connect({ metadata: { "api-key": "wrong" } });
	 * client.onDisconnect().assert("refused", (reason) => reason.code === status.UNAUTHENTICATED);
	 * ```
	 */
	onDisconnect(): AsyncClientHookBuilder<DisconnectReason> {
		return this.registerStep(
			{
				type: "onDisconnect",
				description: `Handle disconnection`,
				params: {},
				handlers: [],
				mode: "hook",
			},
			AsyncClientHookBuilder<DisconnectReason>
		);
	}

	/**
	 * Handle every event from the server, whether it arrives before or after the step starts.
	 *
	 * @param eventType - Event type to match
	 * @param options - Optional settings: matcher to filter by payload
	 */
	onEvent<K extends AsyncServerMessageType<P>, TLoose = unknown>(
		eventType: K,
		options?: { matcher?: (payload: ExtractEventPayload<P, K, TLoose>) => boolean }
	): AsyncClientHookBuilder<ExtractEventPayload<P, K, TLoose>> {
		const check = this.argumentsOf("onEvent");
		check.name("eventType", eventType);
		check.hookOptions(options);
		return this.registerStep(
			{
				type: "onEvent",
				description: `Handle event ${eventType}`,
				params: {
					eventType,
					matcher: options?.matcher,
				},
				handlers: [],
				mode: "hook",
			},
			AsyncClientHookBuilder<ExtractEventPayload<P, K, TLoose>>
		);
	}

	/**
	 * Wait for an event from the server.
	 *
	 * An event that arrived earlier in the test case counts as well. Every wait step needs its own event.
	 *
	 * @param eventType - Event type to match
	 * @param options.matcher - Filter by payload
	 * @param options.strictOrder - An event before the step started is an error
	 */
	waitEvent<K extends AsyncServerMessageType<P>, TLoose = unknown>(
		eventType: K,
		options?: { matcher?: (payload: ExtractEventPayload<P, K, TLoose>) => boolean } & WaitOptions
	): AsyncClientHookBuilder<ExtractEventPayload<P, K, TLoose>> {
		const check = this.argumentsOf("waitEvent");
		check.name("eventType", eventType);
		check.hookOptions(options, ["matcher", "strictOrder"]);
		return this.registerStep(
			{
				type: "waitEvent",
				description: `Wait for event ${eventType}`,
				params: {
					eventType,
					matcher: options?.matcher,
					strictOrder: options?.strictOrder,
				},
				handlers: [],
				mode: "wait",
			},
			AsyncClientHookBuilder<ExtractEventPayload<P, K, TLoose>>
		);
	}
}
