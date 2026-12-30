/**
 * HTTP Protocol Adapters
 *
 * Server and client adapters for HTTP protocol. They translate between the messages of hooks and those
 * on the connection.
 */

import { untilAborted } from "../../components/base/base.utils";
import { checkTls } from "../../errors/checks";
import { createError } from "../../errors/create-error";
import { CodecError, TesturioError } from "../../errors/testurio-error";
import { patience } from "../../execution/time-limit";
import { toError } from "../../utils";
import type {
	Address,
	ClientProtocolConfig,
	ISyncClientAdapter,
	ISyncServerAdapter,
	RequestContext,
	RequestOptions,
	RequestOutcome,
	ServerProtocolConfig,
} from "../base";
import { addressText } from "./address";
import { readBody, uncompress } from "./body";
import { getHeader, upgradeHeaders, withoutHeaders } from "./headers";
import type { HttpRequest, HttpRequestOptions, HttpResponse } from "./http.types";
import { encodeResponse } from "./message-checks";
import { createNodeClient } from "./node-client";
import { startNodeServer } from "./node-server";
import {
	encodeContent,
	parseResponse,
	receiveRequest,
	receiveResponse,
	requestToForward,
	responseToReturn,
	targetOf,
} from "./proxy";
import { requestError } from "./request-error";
import { normalPath, requestType } from "./routes";
import { stopOf } from "./web-body";
import type {
	BodyBytes,
	EncodedRequest,
	EncodedResponse,
	FullRequest,
	FullResponse,
	FullUpgradeAnswer,
	WireClient,
	WireRequest,
	WireResponse,
	WireServer,
} from "./wire.types";

type RequestHandler = (
	messageType: string,
	request: HttpRequest,
	context?: RequestContext
) => Promise<RequestOutcome<HttpResponse>>;

/** Status and method decide whether a body, and which of its headers, may be sent */
function completeResponse(response: FullResponse, method: string): WireResponse {
	const { status, headers, body } = response;
	if (status === 204 || status < 200) {
		return { ...response, headers: withoutHeaders(headers, ["content-length", "transfer-encoding"]), body: undefined };
	}
	// It has no content, but says so with a length
	if (status === 205) {
		const kept = withoutHeaders(headers, ["content-length", "content-type"]);
		return { ...response, headers: [...kept, ["Content-Length", "0"]], body: undefined };
	}
	if (status === 304) return { ...response, body: undefined };
	const isHead = method === "HEAD";
	const hasLength = getHeader(headers, "content-length") !== undefined || (isHead && !body);
	return {
		...response,
		headers: hasLength ? headers : [...headers, ["Content-Length", String(body?.length ?? 0)]],
		body: isHead ? undefined : body,
	};
}

async function complete(response: EncodedResponse): Promise<FullResponse> {
	return { ...response, body: await response.body };
}

/**
 * HTTP Server Adapter
 * Owns a running server, itself owned by the component
 */
export class HttpServerAdapter implements ISyncServerAdapter {
	private server!: WireServer;
	/** Requests that arrive before it is set have no hook */
	private requestHandler: RequestHandler = async () => ({ kind: "unhandled" });

	private constructor() {}

	/**
	 * Create and start HTTP server adapter
	 */
	static async create({ listenAddress, tls }: ServerProtocolConfig): Promise<HttpServerAdapter> {
		const adapter = new HttpServerAdapter();
		const { host, port } = listenAddress;
		const options = { host, port, tls: checkTls(tls, { server: true }) };
		try {
			adapter.server = await startNodeServer(options, (request, signal) => adapter.answer(request, signal));
		} catch (cause) {
			const address = addressText(listenAddress);
			const isInUse = cause instanceof Error && "code" in cause && cause.code === "EADDRINUSE";
			const hint = isInUse ? "stop the program that uses the port, or listen on port 0 to get a free one." : undefined;
			throw createError("ERR_COMPONENT_START", { address, reason: toError(cause).message, hint }, { cause });
		}
		return adapter;
	}

	get address(): Address {
		return { host: this.server.host, port: this.server.port };
	}

	onRequest<TReq = unknown, TRes = unknown>(
		handler: (messageType: string, request: TReq, context?: RequestContext) => Promise<RequestOutcome<TRes>>
	): void {
		this.requestHandler = handler as RequestHandler;
	}

	/**
	 * A WebSocket goes straight to the backend. One that it does not take becomes a request like any other whose
	 * backend has failed: the component tells the running test cases, and a hook may still answer.
	 */
	forwardTo(backend: () => ISyncClientAdapter | undefined): void {
		this.server.onUpgrade(async (wire, signal) => {
			const client = backend();
			if (!(client instanceof HttpClientAdapter)) throw STOPPED;
			try {
				return await client.upgrade(wire, signal);
			} catch (error) {
				const request = receiveRequest({ wire: { ...wire, body: undefined } });
				failures.set(request, toError(error));
				const response = await this.respond(request, signal);
				return response && { response };
			}
		});
	}

	private async answer(incoming: WireRequest, signal: AbortSignal): Promise<WireResponse | null> {
		const wire: FullRequest = { ...incoming, body: await readBody(incoming.body) };
		const plain = wire.body && (await uncompress(wire.body, getHeader(wire.headers, "content-encoding")));
		const request = receiveRequest({ wire, plain });
		const response = await this.respond(request, signal);
		return response && completeResponse(response, wire.method);
	}

	private async respond(request: HttpRequest, signal: AbortSignal): Promise<FullResponse | null> {
		const isReadable = normalPath(request.path) !== undefined;
		const context = { signal, unhandled: isReadable ? "404" : "400" };
		try {
			const outcome = await this.requestHandler(requestType(request), request, context);
			if (outcome.kind === "drop") return null;
			if (outcome.kind === "answer") {
				const { response, received = response } = outcome;
				return await complete(responseToReturn(received, response) ?? encodeResponse(response));
			}
			if (isReadable) return await complete(encodeResponse({ code: 404, body: { error: "Not Found" } }));
			const error = "Bad Request: the path has a broken encoding";
			return await complete(encodeResponse({ code: 400, body: { error } }));
		} catch (error) {
			// The component has recorded the error for its test case
			const isUpstream = error instanceof TesturioError && error.code === "ERR_UPSTREAM";
			const code = isUpstream ? error.details.status : 500;
			if (typeof code !== "number") return null;
			return complete(encodeResponse({ code, body: { error: toError(error).message } }));
		}
	}

	async stop(): Promise<void> {
		await this.server.close();
	}
}

/** Requests for a WebSocket with which the backend has failed: it is not asked again */
const failures = new WeakMap<object, Error>();

const STOPPED = new Error("client stopped");
const TIMED_OUT = new Error("the time limit has passed");

/**
 * HTTP Client Adapter
 * Owns a pool of connections, itself owned by the component
 */
export class HttpClientAdapter implements ISyncClientAdapter {
	/** Requests in flight and what ends them */
	private readonly running = new Map<AbortController, Promise<unknown>>();
	private isClosed = false;

	private constructor(
		private readonly client: WireClient,
		private readonly address: string,
		private readonly timeout: number,
		private readonly keepHost?: boolean
	) {}

	/**
	 * Create HTTP client adapter
	 */
	static async create(
		config: ClientProtocolConfig,
		options: { timeout: number; maxConnections: number; keepHost?: boolean }
	): Promise<HttpClientAdapter> {
		const { host, port } = config.targetAddress;
		const tls = checkTls(config.tls);
		const client = createNodeClient({
			host,
			port,
			maxConnections: options.maxConnections,
			tls: tls && {
				ca: tls.ca,
				cert: tls.cert,
				key: tls.key,
				servername: tls.serverName,
				rejectUnauthorized: !tls.insecureSkipVerify,
			},
		});
		const timeout = config.timeouts?.requestTimeout ?? options.timeout;
		return new HttpClientAdapter(client, addressText({ host, port }), timeout, options.keepHost);
	}

	async request<TReq = unknown, TRes = unknown>(
		messageType: string,
		data: TReq,
		{ timeout, signal, received }: RequestOptions = {}
	): Promise<TRes> {
		const failure = failures.get(Object(received));
		if (failure) throw failure;
		const request = data as HttpRequestOptions;
		const forwarded =
			received === undefined ? undefined : requestToForward(received as HttpRequest, request, this.keepHost);
		const wire = forwarded ?? this.encode(messageType, request);
		const limit = request.timeout ?? timeout ?? this.timeout;

		const controller = new AbortController();
		const response = this.exchange(messageType, wire, { controller, signal, limit, isUpstream: !!forwarded });
		this.running.set(controller, response);
		try {
			return (await response) as TRes;
		} finally {
			this.running.delete(controller);
		}
	}

	/** For a proxy: ask the backend for a WebSocket. It lives on when this adapter is closed. */
	async upgrade(request: WireRequest, signal: AbortSignal): Promise<FullUpgradeAnswer> {
		const controller = new AbortController();
		const abort = () => controller.abort(signal.reason);
		signal.addEventListener("abort", abort);
		const { timeout: limit } = this;
		const timer = patience(limit) ? setTimeout(() => controller.abort(TIMED_OUT), limit) : undefined;
		let hasHeaders = false;
		try {
			const headers = upgradeHeaders(request.headers, this.keepHost);
			const { response, connection } = await this.client.upgrade({ ...request, headers }, controller.signal);
			hasHeaders = true;
			return { response: { ...response, body: await readBody(response.body) }, connection };
		} catch (cause) {
			const timeout = cause === TIMED_OUT ? limit : undefined;
			const [path] = request.target.split("?");
			const place = { operation: requestType({ ...request, path }), address: this.address };
			throw requestError({ ...place, cause, timeout, hasHeaders, isUpstream: true });
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		}
	}

	private encode(operation: string, request: HttpRequestOptions): EncodedRequest {
		try {
			if (!request?.method || !request.path) throw new Error("method and path are needed");
			const { method, headers, body } = request;
			// Characters that a request line cannot hold are encoded, everything else stays as it is
			const target = targetOf(request).replace(/[^!-~]+/g, encodeURI);
			return { method: method.toUpperCase(), target, ...encodeContent({ headers, body }) };
		} catch (cause) {
			if (cause instanceof TesturioError) throw cause;
			throw requestError({ operation, address: this.address, cause, hasHeaders: false, isUpstream: false });
		}
	}

	private async exchange(
		operation: string,
		request: EncodedRequest,
		options: { controller: AbortController; signal?: AbortSignal; limit: number; isUpstream: boolean }
	): Promise<HttpResponse> {
		const { controller, signal, limit, isUpstream } = options;
		const abort = () => controller.abort(signal?.reason);
		signal?.addEventListener("abort", abort);
		if (signal?.aborted) abort();
		if (this.isClosed) controller.abort(STOPPED);
		const timer = patience(limit) ? setTimeout(() => controller.abort(TIMED_OUT), limit) : undefined;
		let hasHeaders = false;
		try {
			const body = await untilEnded(request.body, controller.signal);
			const response = await this.client.send({ ...request, body }, controller.signal);
			hasHeaders = true;
			return await receive({ ...response, body: await readBody(response.body) }, isUpstream);
		} catch (error) {
			const { aborted, reason } = controller.signal;
			// Its body could not be read, so nothing was sent
			if (!aborted && error instanceof CodecError) throw error;
			const cause = aborted ? reason : error;
			const timeout = cause === TIMED_OUT ? limit : undefined;
			throw requestError({ operation, address: this.address, cause, timeout, hasHeaders, isUpstream });
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
		}
	}

	async close(): Promise<void> {
		this.isClosed = true;
		const running = [...this.running];
		for (const [controller] of running) controller.abort(STOPPED);
		await Promise.allSettled(running.map(([, response]) => response));
		this.client.close();
	}
}

/** The bytes of a body, unless the request ends before they are read */
async function untilEnded(body: BodyBytes | undefined, signal: AbortSignal): Promise<Uint8Array | undefined> {
	if (!(body instanceof Promise)) return body;
	const outcome = await untilAborted(body, signal);
	if (!outcome) {
		stopOf(body)?.();
		throw signal.reason;
	}
	return outcome.value;
}

/** Only a proxy looks into compressed bodies, because its hooks read what is only passing through */
async function receive(wire: FullResponse, isUpstream: boolean): Promise<HttpResponse> {
	if (!isUpstream) return parseResponse({ wire });
	const plain = wire.body && (await uncompress(wire.body, getHeader(wire.headers, "content-encoding")));
	return receiveResponse({ wire, plain });
}
