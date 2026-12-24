/**
 * The other side of HTTP tests: servers and clients that show what is on the connection.
 */

import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import * as net from "node:net";
import { resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import {
	type ClientProtocolConfig,
	HttpProtocol,
	type HttpProtocolOptions,
	type HttpRequest,
	type HttpRequestOptions,
	type HttpResponse,
	type ISyncServerAdapter,
	type RequestContext,
	type RequestOutcome,
	type ServerProtocolConfig,
	TesturioError,
} from "testurio";
import { onTestFinished } from "vitest";

export const HOST = "127.0.0.1";

const readTls = (name: string) => readFileSync(resolve(__dirname, "../fixtures/tls", name), "utf8");
/** A certificate for "localhost" that is its own authority */
export const CERT = readTls("cert.pem");
export const KEY = readTls("key.pem");

/** Everything that a test opens is closed at its end */
export function listen(server: net.Server, port = 0, host = HOST): Promise<number> {
	const sockets = new Set<Socket>();
	server.on("connection", (socket: Socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.on("close", () => sockets.delete(socket));
	});
	onTestFinished(() => {
		server.close();
		for (const socket of sockets) socket.destroy();
	});
	return new Promise((done, fail) => {
		server.once("error", fail);
		server.listen(port, host, () => done((server.address() as AddressInfo).port));
	});
}

export interface SeenRequest {
	method?: string;
	url?: string;
	headers: http.IncomingHttpHeaders;
	rawHeaders: string[];
	body: Buffer;
}

export type Backend = { port: number; seen: SeenRequest[]; server: http.Server };

/** A server on node:http that notes every request, then lets `answer` reply. The default answer is `{"a":1}`. */
export async function startBackend(
	answer: (req: http.IncomingMessage, res: http.ServerResponse) => unknown = (_, res) => {
		res.writeHead(200, { "content-type": "application/json" }).end('{"a":1}');
	},
	options: { tls?: https.ServerOptions; port?: number } = {}
): Promise<Backend> {
	const seen: SeenRequest[] = [];
	const listener: http.RequestListener = async (req, res) => {
		const { method, url, headers, rawHeaders } = req;
		// The client may leave in the middle of its request
		const body = await buffer(req).catch(() => Buffer.alloc(0));
		seen.push({ method, url, headers, rawHeaders, body });
		await answer(req, res);
	};
	const server = options.tls ? https.createServer(options.tls, listener) : http.createServer(listener);
	return { port: await listen(server, options.port), seen, server };
}

/** Answers every request with fixed bytes, or leaves the socket to `respond` */
export function startRawServer(respond: string | ((socket: Socket, count: number) => void)) {
	let count = 0;
	const server = net.createServer((socket) => {
		socket.on("data", () => {
			count++;
			if (typeof respond === "string") socket.end(respond);
			else respond(socket, count);
		});
	});
	return listen(server);
}

type HttpClient = {
	request(data: HttpRequestOptions, options?: { timeout?: number; signal?: AbortSignal }): Promise<HttpResponse>;
	close(): Promise<void>;
};

export async function createClient(
	config: Omit<ClientProtocolConfig, "targetAddress"> & { host?: string; port: number },
	options: HttpProtocolOptions = {}
): Promise<HttpClient> {
	const { host = HOST, port, ...rest } = config;
	const client = await new HttpProtocol(options).createClient({ ...rest, targetAddress: { host, port } });
	onTestFinished(() => client.close());
	return {
		request: (data, limits) => client.request<HttpRequestOptions, HttpResponse>("op", data, limits),
		close: () => client.close(),
	};
}

export type MockHandler = (
	request: HttpRequest,
	context: RequestContext,
	messageType: string
) => Promise<RequestOutcome<HttpResponse>> | RequestOutcome<HttpResponse>;

export async function startServer(
	handler: MockHandler | HttpResponse,
	config: Partial<ServerProtocolConfig> = {}
): Promise<ISyncServerAdapter & { port: number }> {
	const listenAddress = { host: HOST, port: 0 };
	const server = await new HttpProtocol().createServer({ listenAddress, ...config });
	onTestFinished(() => server.stop());
	server.onRequest<HttpRequest, HttpResponse>(async (type, request, context = {}) =>
		typeof handler === "function" ? handler(request, context, type) : { kind: "answer", response: handler }
	);
	return Object.assign(server, { port: server.address?.port ?? 0 });
}

export interface RawResponse {
	status?: number;
	reason?: string;
	headers: http.IncomingHttpHeaders;
	rawHeaders: string[];
	body: Buffer;
	complete: boolean;
}

export interface CallOptions extends https.RequestOptions {
	port: number;
	body?: string | Uint8Array;
	/** Sent one after another without a length */
	chunks?: string[];
	tls?: boolean;
}

/** One request on its own connection. `complete` is false when the connection broke before the end of the response. */
export function call({ body, chunks, tls, ...options }: CallOptions): Promise<RawResponse> {
	return new Promise((done, fail) => {
		const host = tls ? { host: "localhost", ca: CERT } : { host: HOST };
		const request = (tls ? https : http).request({ agent: false, ...host, ...options }, (res) => {
			const parts: Buffer[] = [];
			const { statusCode: status, statusMessage: reason, headers, rawHeaders } = res;
			const finish = () =>
				done({ status, reason, headers, rawHeaders, body: Buffer.concat(parts), complete: res.complete });
			res.on("data", (part: Buffer) => parts.push(part));
			res.on("error", finish);
			res.on("close", finish);
		});
		request.on("error", fail);
		for (const chunk of chunks ?? []) request.write(chunk);
		request.end(body);
	});
}

/** The error of testurio with which a promise is rejected */
export async function failureOf(promise: Promise<unknown>): Promise<TesturioError> {
	const outcome = await promise.then(
		(value) => ({ value }),
		(error: unknown) => ({ error })
	);
	if ("error" in outcome && outcome.error instanceof TesturioError) return outcome.error;
	throw new Error("Expected a TesturioError", { cause: outcome });
}
