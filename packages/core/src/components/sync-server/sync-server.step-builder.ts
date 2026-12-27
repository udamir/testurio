/**
 * Sync Server Step Builder - Declarative API for server request/response handling.
 */

import { isObject } from "../../errors/checks";
import type { ISyncProtocol, SyncOperationId } from "../../protocols/base";
import type { ITestCaseContext } from "../base/base.types";
import { BaseStepBuilder } from "../base/step-builder";
import type { WaitOptions } from "../base/wait-options";
import type { ServerHookParams } from "./request-matcher";
import type { Server } from "./sync-server.component";
import { needsTarget, SyncServerHookBuilder } from "./sync-server.hook-builder";
import type {
	ExtractServerRequest,
	MockAnswer,
	ProxyAnswer,
	ProxyRequest,
	ProxyResponse,
	ServerHookArguments,
} from "./sync-server.types";

export class SyncServerStepBuilder<P extends ISyncProtocol = ISyncProtocol> extends BaseStepBuilder {
	constructor(
		context: ITestCaseContext,
		private readonly server: Server<P>
	) {
		super(context, server);
	}

	/**
	 * Handle every incoming request, whenever it arrives.
	 *
	 * @param options - For HTTP `method` and `path`, unless the schema of the protocol has them.
	 *   `matcher` gets the request and decides whether the hook takes it.
	 */
	onRequest<K extends SyncOperationId<P>>(
		messageType: K,
		...[options]: ServerHookArguments<P, K>
	): SyncServerHookBuilder<ExtractServerRequest<P, K>, MockAnswer<P, K>, ProxyRequest<P, K>> {
		const params = this.hookParams("onRequest", messageType, options);
		return this.registerStep(
			{
				type: "onRequest",
				description: `Handle request ${messageType}`,
				params,
				handlers: [],
				mode: "hook",
			},
			SyncServerHookBuilder<ExtractServerRequest<P, K>, MockAnswer<P, K>, ProxyRequest<P, K>>
		);
	}

	/**
	 * Wait for one incoming request.
	 *
	 * A request that arrived earlier in the test case counts as well. The handlers run when it arrives, so its
	 * sender gets the answer at once. Every wait step needs its own request.
	 *
	 * @param options - As for `onRequest()`. With `strictOrder: true` a request before this step is an error.
	 */
	waitRequest<K extends SyncOperationId<P>>(
		messageType: K,
		...[options]: ServerHookArguments<P, K, WaitOptions>
	): SyncServerHookBuilder<ExtractServerRequest<P, K>, MockAnswer<P, K>, ProxyRequest<P, K>> {
		const params = this.hookParams("waitRequest", messageType, options);
		return this.registerStep(
			{
				type: "waitRequest",
				description: `Wait for request ${messageType}`,
				params,
				handlers: [],
				mode: "wait",
			},
			SyncServerHookBuilder<ExtractServerRequest<P, K>, MockAnswer<P, K>, ProxyRequest<P, K>>
		);
	}

	/**
	 * Handle response from target (proxy mode).
	 *
	 * @param options - The same as for the request of the response; `matcher` gets that request
	 */
	onResponse<K extends SyncOperationId<P>>(
		messageType: K,
		...[options]: ServerHookArguments<P, K>
	): SyncServerHookBuilder<ProxyResponse<P, K>, MockAnswer<P, K>, ProxyAnswer<P, K>> {
		const params = this.hookParams("onResponse", messageType, options);
		return this.registerStep(
			{
				type: "onResponse",
				description: `Handle response ${messageType}`,
				params,
				handlers: [],
				mode: "hook",
			},
			SyncServerHookBuilder<ProxyResponse<P, K>, MockAnswer<P, K>, ProxyAnswer<P, K>>
		);
	}

	/** Check the arguments of a hook and separate its matcher from what belongs to the protocol */
	private hookParams(method: string, messageType: string, options: object | undefined): ServerHookParams {
		const check = this.argumentsOf(method);
		check.name("messageType", messageType);
		if (method === "onResponse" && !this.server.isProxy) throw needsTarget(check);
		if (options !== undefined && !isObject(options)) throw check.invalid("options", "an object", options);
		const { matcher, strictOrder, ...route }: Record<string, unknown> = { ...options };
		if (strictOrder !== undefined && method !== "waitRequest") {
			throw check.invalid("options.strictOrder", "an option of waitRequest() only", strictOrder);
		}
		check.strictOrder(strictOrder);
		if (matcher !== undefined && typeof matcher !== "function") {
			throw check.invalid("options.matcher", "a function", matcher);
		}
		const params: ServerHookParams = {
			messageType,
			options: Object.keys(route).length > 0 ? route : undefined,
			matcher: matcher as ServerHookParams["matcher"],
			strictOrder: strictOrder === true,
		};
		this.server.checkOperation(method, params);
		return params;
	}
}
