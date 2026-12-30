/**
 * Sync Client Step Builder
 *
 * Builder for sync client operations (HTTP/gRPC unary requests).
 * Implements the declarative sequential pattern:
 *   request() -> onResponse()/waitResponse()
 *
 * Response handling methods:
 * - onResponse() / waitResponse(): the response can arrive before or after the step starts
 * - waitResponse() with strictOrder: it is an error when the response arrives before the step starts
 *
 * Per design:
 * - Contains NO logic, only step registration
 * - All execution logic is in the Component
 *
 * The request step's hook-style builder (`SyncClientRequestBuilder`) lives in
 * this file alongside `SyncClientStepBuilder` so that `.onResponse()` can
 * delegate straight back to the step builder without crossing a file boundary.
 * The response hook-style builder lives in `sync-client.response-hook-builder.ts`.
 */

import { createError } from "../../errors/create-error";
import type { ISyncProtocol, SyncOperationId } from "../../protocols/base";
import type { ITestCaseContext } from "../base/base.types";
import { BaseHookBuilder } from "../base/hook-builder";
import type { RetryOptions, RetryPredicate } from "../base/retry.types";
import type { Step, ValueOrFactory } from "../base/step.types";
import { BaseStepBuilder } from "../base/step-builder";
import { stepOperation } from "../base/wait-message";
import type { WaitOptions } from "../base/wait-options";
import { DeclaredRequests } from "./declared-requests";
import type { Client } from "./sync-client.component";
import { SyncClientHookBuilder } from "./sync-client.hook-builder";
import type { ExtractClientResponse, ExtractRequestData, ProtocolRawResponse } from "./sync-client.types";

/**
 * Sync Client Request Hook Builder
 *
 * Returned by `Client.request(...)`. Owns the `request` step directly so
 * chained modifiers like `.retry(...)` can mutate `step.params` via the
 * standard `setParam` mechanism (symmetric with `DataSourceHookBuilder`).
 *
 * Lives in the same file as `SyncClientStepBuilder` so `.onResponse()` can
 * delegate straight back to the step builder without an extra import.
 *
 * @template P - Protocol type
 * @template K - Operation key
 * @template TResponse - Response that ends `retry()`, or any response of the operation
 */
export class SyncClientRequestBuilder<
	P extends ISyncProtocol,
	K extends SyncOperationId<P>,
	TResponse = ExtractClientResponse<P, K>,
> extends BaseHookBuilder {
	private readonly stepBuilder: SyncClientStepBuilder<P>;

	constructor(step: Step, stepBuilder: SyncClientStepBuilder<P>) {
		super(step);
		this.stepBuilder = stepBuilder;
		stepBuilder.requests.add(step);
	}

	/**
	 * Chain a response handler for this request — registers a separate
	 * `onResponse` step that belongs to exactly this request.
	 *
	 * Returns the response hook builder for `.assert()` / `.transform()` /
	 * `.timeout()` / `.validate()` chaining.
	 */
	onResponse(): SyncClientHookBuilder<TResponse> {
		return this.stepBuilder.responseStep<TResponse>("onResponse", this.step);
	}

	/**
	 * Poll this request: keep firing it until the predicate returns false,
	 * or the overall timeout elapses.
	 *
	 * Retry-WHILE semantics: predicate returns `true` → retry, `false` → stop
	 * and deliver the terminal response to any matching `onResponse` / `waitResponse` hook.
	 *
	 * Defaults: `timeout = 5000` ms, `interval = 1000` ms, `retryOnError = true`.
	 *
	 * Mutates `step.params.retry` directly via `setParam` — identical mechanism
	 * to `DataSourceHookBuilder.retry()`.
	 *
	 * @example
	 *   // Use all defaults (5s timeout, 1s interval).
	 *   api.request("getStatus", { method: "GET", path: "/status" })
	 *      .retry((res) => res.code !== 200);
	 *
	 * @example
	 *   // Override timeout only.
	 *   api.request("getStatus", { method: "GET", path: "/status" })
	 *      .retry((res) => res.code !== 200, 3000);
	 *
	 * @example
	 *   // Override both timeout and interval.
	 *   api.request("getStatus", { method: "GET", path: "/status" })
	 *      .retry((res) => res.code !== 200, { timeout: 3000, interval: 250 });
	 *
	 * @example
	 *   // A type guard takes the responses that are not the last one out of the type
	 *   api.request("getStatus", { method: "GET", path: "/status" })
	 *      .retry((res): res is Pending => res.code === 202)
	 *      .onResponse()
	 *      .assert((res) => res.body.result === "ok");
	 */
	retry<TAgain extends TResponse>(
		predicate: (response: TResponse) => response is TAgain,
		timeoutOrOptions?: number | RetryOptions
	): SyncClientRequestBuilder<P, K, Exclude<TResponse, TAgain>>;
	retry(predicate: RetryPredicate<TResponse>, timeoutOrOptions?: number | RetryOptions): this;
	retry(predicate: RetryPredicate<TResponse>, timeoutOrOptions?: number | RetryOptions): unknown {
		return this.setRetry(predicate, timeoutOrOptions);
	}
}

/**
 * Sync Client Step Builder
 *
 * Provides declarative API for sync request/response flows.
 * All methods register steps - no execution logic here.
 *
 * @template P - Protocol type (ISyncProtocol) - contains service definition via __types.service
 */
export class SyncClientStepBuilder<P extends ISyncProtocol = ISyncProtocol> extends BaseStepBuilder {
	/** @internal */
	readonly requests: DeclaredRequests;

	constructor(
		context: ITestCaseContext,
		private readonly client: Client<P>
	) {
		super(context, client);
		this.requests = new DeclaredRequests(context, client);
	}

	/**
	 * Send a request (generic API for all sync protocols)
	 *
	 * After receiving response, triggers matching onResponse hooks.
	 * Returns a step-owning request builder for fluent chaining of `.onResponse()` and `.retry(...)`.
	 *
	 * @param messageType - Message type identifier (operationId for HTTP, method name for gRPC)
	 * @param data - Request data (type comes directly from service definition), or a function that returns it.
	 *   `timeout` in it is the limit for this request in ms, instead of that of the protocol.
	 * @param traceId - Optional traceId for explicit correlation with onResponse()
	 * @returns SyncClientRequestBuilder for chaining `.onResponse()` / `.retry(...)`
	 *
	 * @example
	 * ```typescript
	 * // Without chaining (existing pattern)
	 * api.request("getUsers", { method: "GET", path: "/users" });
	 * api.onResponse("getUsers").assert((res) => res.code === 200);
	 *
	 * // With chaining (new pattern)
	 * api.request("getUsers", { method: "GET", path: "/users" })
	 *    .onResponse()
	 *    .assert((res) => res.code === 200);
	 *
	 * // With retry
	 * api.request("getStatus", { method: "GET", path: "/status" })
	 *    .retry((res) => res.code !== 200, 3000);
	 * ```
	 */
	request<K extends SyncOperationId<P>>(
		messageType: K,
		data: ValueOrFactory<ExtractRequestData<P, K>> | (() => Promise<ExtractRequestData<P, K>>),
		traceId?: string
	): SyncClientRequestBuilder<P, K> {
		this.argumentsOf("request").name("messageType", messageType);
		if (typeof data !== "function") this.client.checkRequest(data);
		return this.registerStep(
			{
				type: "request",
				description: `Request ${messageType}${traceId ? ` (${traceId})` : ""}`,
				params: {
					messageType,
					data,
					traceId,
				},
				handlers: [],
				mode: "action",
			},
			SyncClientRequestBuilder<P, K>,
			this
		);
	}

	/**
	 * Handle the response, whether it arrives before or after the step starts.
	 *
	 * It gets the response of the request with the same trace id. Without one: of the oldest request of this
	 * operation above it that has no response step yet, or of the latest when all have one.
	 *
	 * @param messageType - Message type to match
	 * @param traceId - Optional traceId for explicit correlation
	 */
	onResponse<K extends SyncOperationId<P>, TLoose = ProtocolRawResponse<P>>(
		messageType: K,
		traceId?: string
	): SyncClientHookBuilder<ExtractClientResponse<P, K, TLoose>> {
		return this.responseStep<ExtractClientResponse<P, K, TLoose>>(
			"onResponse",
			this.requestOf("onResponse", messageType, traceId),
			{ traceId }
		);
	}

	/**
	 * Wait for the response. One that has arrived already counts as well.
	 * Which response it gets is the same as for `onResponse()`.
	 *
	 * @param messageType - Message type to match
	 * @param traceIdOrOptions - Trace id for explicit correlation, alone or in the options. With
	 *   `strictOrder: true` a response before this step is an error.
	 */
	waitResponse<K extends SyncOperationId<P>, TLoose = ProtocolRawResponse<P>>(
		messageType: K,
		traceIdOrOptions?: string | WaitResponseOptions
	): SyncClientHookBuilder<ExtractClientResponse<P, K, TLoose>> {
		const options = typeof traceIdOrOptions === "string" ? { traceId: traceIdOrOptions } : (traceIdOrOptions ?? {});
		this.argumentsOf("waitResponse").hookOptions(options, ["traceId", "strictOrder"]);
		const { traceId, strictOrder } = options;
		const request = this.requestOf("waitResponse", messageType, traceId);
		return this.responseStep<ExtractClientResponse<P, K, TLoose>>("waitResponse", request, { traceId, strictOrder });
	}

	private requestOf(method: ResponseStepType, operation: string, traceId?: string): Step {
		this.argumentsOf(method).name("messageType", operation);
		const request = this.requests.find(operation, traceId);
		if (request) return request;
		throw createError("ERR_RESPONSE_WITHOUT_REQUEST", {
			component: this.component.name,
			method,
			operation,
			traceId: traceId === undefined ? undefined : `, "${traceId}"`,
			declared: this.requests.describe().join(", ") || "none",
		});
	}

	/**
	 * Add the step that gets the response of `request`
	 * @internal
	 */
	responseStep<TResponse>(
		type: ResponseStepType,
		request: Step,
		{ traceId = (request.params as { traceId?: string }).traceId, strictOrder }: WaitResponseOptions = {}
	): SyncClientHookBuilder<TResponse> {
		const operation = stepOperation(request) ?? "";
		const isWait = type === "waitResponse";
		this.requests.answer(request);
		return this.registerStep(
			{
				type,
				description: `${isWait ? "Wait for response" : "Handle response for"} ${operation}${traceId ? ` (${traceId})` : ""}`,
				params: { messageType: operation, traceId, strictOrder, request },
				handlers: [],
				mode: isWait ? "wait" : "hook",
			},
			SyncClientHookBuilder<TResponse>
		);
	}
}

interface WaitResponseOptions extends WaitOptions {
	/** Of the request whose response is waited for */
	traceId?: string;
}

type ResponseStepType = "onResponse" | "waitResponse";
