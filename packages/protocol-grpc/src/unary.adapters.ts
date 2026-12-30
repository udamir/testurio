/**
 * gRPC Unary Protocol Adapters
 *
 * Server and client adapters for gRPC unary (request/response) protocol.
 */

import * as grpc from "@grpc/grpc-js";
import type {
	Address,
	ClientProtocolConfig,
	ISyncClientAdapter,
	ISyncServerAdapter,
	RequestContext,
	RequestOptions,
	RequestOutcome,
	RequestResult,
	ServerProtocolConfig,
} from "testurio";
import { createError, formatAddress, patience } from "testurio/internal";
import { createClientCredentials, targetNameOptions } from "./credentials";
import { describeStatus, isErrorStatus, toAnswer, toRequest } from "./message-checks";
import { createGrpcMetadata, extractGrpcMetadata } from "./metadata";
import { type GrpcSchema, isStream, refuseStream } from "./schema-loader";
import { type RunningServer, shutdownServer, startServer } from "./server";
import type { GrpcAnswer, GrpcOperationRequest, GrpcOperationResponse } from "./types";

// =============================================================================
// Server Adapter
// =============================================================================

type RequestHandler = (
	operation: string,
	request: GrpcOperationRequest,
	context: RequestContext
) => Promise<RequestOutcome<GrpcAnswer>>;

/** Milliseconds by which a timer of Node can be early, because it starts from the time of the event loop */
const TIMER_TOLERANCE = 5;

/** What a handler of @grpc/grpc-js passes to its callback */
interface UnaryReply {
	metadata?: GrpcAnswer["metadata"];
	error?: Partial<grpc.StatusObject>;
	payload?: unknown;
	trailers?: grpc.Metadata;
}

/**
 * gRPC Unary Server Adapter
 *
 * Owns a running server, itself owned by the component
 */
export class GrpcUnaryServerAdapter implements ISyncServerAdapter {
	private running!: RunningServer;
	/** Requests that arrive before it is set have no hook */
	private requestHandler: RequestHandler = async () => ({ kind: "unhandled" });

	private constructor() {}

	/**
	 * Create and start gRPC unary server adapter
	 */
	static async create(
		config: ServerProtocolConfig,
		{ schema, channelOptions }: { schema: GrpcSchema; channelOptions?: grpc.ChannelOptions }
	): Promise<GrpcUnaryServerAdapter> {
		const adapter = new GrpcUnaryServerAdapter();
		adapter.running = await startServer(config, {
			services: schema.services.values(),
			channelOptions,
			handlerOf: (name, method) => (isStream(method) ? undefined : adapter.handlerOf(name)),
		});
		return adapter;
	}

	get address(): Address {
		return this.running.address;
	}

	private handlerOf(operation: string): grpc.handleUnaryCall<unknown, unknown> {
		return async (call, callback) => {
			const { metadata, error, payload, trailers } = await this.reply(operation, call);
			if (call.cancelled) return;
			if (metadata) call.sendMetadata(createGrpcMetadata(metadata));
			if (error) callback(error);
			else callback(null, payload, trailers);
		};
	}

	private async reply(operation: string, call: grpc.ServerUnaryCall<unknown, unknown>): Promise<UnaryReply> {
		const left = new AbortController();
		call.on("cancelled", () => left.abort());
		const request = { payload: call.request, metadata: extractGrpcMetadata(call.metadata) };
		const context = { signal: left.signal, unhandled: "UNIMPLEMENTED" };
		try {
			const outcome = await this.requestHandler(operation, request, context);
			if (outcome.kind === "drop") {
				return { error: { code: grpc.status.CANCELLED, details: "The request was dropped" } };
			}
			if (outcome.kind === "unhandled") {
				return { error: { code: grpc.status.UNIMPLEMENTED, details: `No mock for ${operation}` } };
			}
			const { code, details = "", metadata, trailers, payload } = toAnswer(operation, outcome.response);
			const last = createGrpcMetadata(trailers);
			if (isErrorStatus(outcome.response)) return { metadata, error: { code, details, metadata: last } };
			return { metadata, payload, trailers: last };
		} catch (error) {
			// The component has recorded the error for its test case
			return { error: { code: statusOf(error), details: error instanceof Error ? error.message : String(error) } };
		}
	}

	onRequest<TReq = unknown, TRes = unknown>(
		handler: (messageType: string, request: TReq, context?: RequestContext) => Promise<RequestOutcome<TRes>>
	): void {
		this.requestHandler = handler as RequestHandler;
	}

	async stop(): Promise<void> {
		await shutdownServer(this.running.server);
	}
}

/** INTERNAL, or what a proxy tells about its backend */
function statusOf(error: unknown): grpc.status {
	if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ERR_UPSTREAM") {
		return grpc.status.INTERNAL;
	}
	const { status } = "details" in error ? Object(error.details) : {};
	return typeof status === "number" ? status : grpc.status.UNAVAILABLE;
}

// =============================================================================
// Client Adapter
// =============================================================================

export interface GrpcUnaryClientOptions {
	schema: GrpcSchema;
	service: grpc.ServiceDefinition;
	channelOptions?: grpc.ChannelOptions;
	/** Limit for a response in ms; none when it is 0 or missing */
	timeout?: number;
}

interface Received {
	response: GrpcOperationResponse & { code: number };
	/** The other side has sent something: otherwise the status comes from the own channel */
	hasAnswered: boolean;
}

/**
 * gRPC Unary Client Adapter
 *
 * Client-side adapter for gRPC unary request/response calls.
 */
export class GrpcUnaryClientAdapter implements ISyncClientAdapter {
	/** Every client with its open calls. An earlier one stays until its last call has ended. */
	private readonly clients = new Map<grpc.Client, Set<grpc.ClientUnaryCall>>();
	private current: grpc.Client;
	private isClosed = false;

	private constructor(
		private readonly connect: () => grpc.Client,
		private readonly address: string,
		private readonly options: GrpcUnaryClientOptions
	) {
		this.current = this.open();
	}

	private open(): grpc.Client {
		const client = this.connect();
		this.clients.set(client, new Set());
		return client;
	}

	/**
	 * Create gRPC unary client adapter. It connects with the first request.
	 */
	static async create(
		{ targetAddress, tls }: ClientProtocolConfig,
		options: GrpcUnaryClientOptions
	): Promise<GrpcUnaryClientAdapter> {
		const address = formatAddress(targetAddress) ?? "";
		const channelOptions = {
			// Clients with one pool also share the pause after a failed connection
			"grpc.use_local_subchannel_pool": 1,
			...targetNameOptions(tls),
			...options.channelOptions,
		};
		const credentials = createClientCredentials(tls);
		const connect = () => new grpc.Client(address, credentials, channelOptions);
		return new GrpcUnaryClientAdapter(connect, address, options);
	}

	/**
	 * After a failed connection a channel pauses for up to two minutes and refuses every call meanwhile, also when
	 * the backend is there again. A new client connects at once.
	 */
	private usableClient(): grpc.Client {
		const old = this.current;
		const state = old.getChannel().getConnectivityState(false);
		// A channel of the user is the same one in a new client, and closing the old client would close it
		if (this.options.channelOptions?.channelOverride) return old;
		if (this.isClosed || state !== grpc.connectivityState.TRANSIENT_FAILURE) return old;
		this.current = this.open();
		this.closeUnused(old);
		return this.current;
	}

	private closeUnused(client: grpc.Client): void {
		if (client === this.current || this.clients.get(client)?.size !== 0) return;
		this.clients.delete(client);
		client.close();
	}

	/** Every status is an answer; only OK is `ok: true` */
	async request<TReq = unknown, TRes = unknown>(
		operation: string,
		data: TReq,
		{ timeout, signal, received }: RequestOptions = {}
	): Promise<TRes> {
		const { schema, service } = this.options;
		const method = schema.method(service, operation, refuseStream);
		const request = toRequest(operation, data);
		const limit = request.timeout ?? timeout ?? this.options.timeout;
		signal?.throwIfAborted();

		const deadline = limit && patience(limit) ? Date.now() + limit : undefined;
		const { response, hasAnswered } = await this.call(method, request, { deadline, signal });
		const { code } = response;
		const place = { operation, address: this.address };
		const reason = describeStatus(response);
		const isOwnStatus = !hasAnswered && reason !== undefined;

		if (this.isClosed) throw createError("ERR_REQUEST_FAILED", { ...place, reason: "client stopped", code });
		signal?.throwIfAborted();
		// Its answer does not matter any more, also when it has sent the same status
		const isLate =
			code === grpc.status.DEADLINE_EXCEEDED && deadline !== undefined && Date.now() >= deadline - TIMER_TOLERANCE;
		if (received !== undefined && (isOwnStatus || isLate)) {
			throw createError("ERR_UPSTREAM", { ...place, reason, code, status: code });
		}
		if (isLate) throw createError("ERR_REQUEST_TIMEOUT", { ...place, timeout: limit });
		const result: RequestResult = reason === undefined ? { ok: true, response } : { ok: false, response, reason, code };
		return result as TRes;
	}

	private call(
		{ path, requestSerialize, responseDeserialize }: grpc.MethodDefinition<unknown, unknown>,
		{ payload, metadata }: { payload?: unknown; metadata?: Readonly<Record<string, unknown>> },
		{ deadline, signal }: { deadline?: number; signal?: AbortSignal }
	): Promise<Received> {
		return new Promise((resolve) => {
			let headers: grpc.Metadata | undefined;
			let failure: grpc.ServiceError | null = null;
			let message: unknown;
			const client = this.usableClient();
			const call = client.makeUnaryRequest(
				path,
				requestSerialize,
				responseDeserialize,
				payload,
				createGrpcMetadata(metadata),
				deadline === undefined ? {} : { deadline },
				(error, value) => {
					failure = error;
					message = value;
				}
			);
			const cancel = () => call.cancel();
			this.clients.get(client)?.add(call);
			signal?.addEventListener("abort", cancel, { once: true });
			call.on("metadata", (received) => {
				headers = received;
			});
			// Follows the callback, and has the trailers also for OK
			call.on("status", (status) => {
				this.clients.get(client)?.delete(call);
				this.closeUnused(client);
				signal?.removeEventListener("abort", cancel);
				const { code, details } = failure ?? status;
				const trailers = extractGrpcMetadata(status.metadata);
				const response: GrpcAnswer = { code, details, metadata: headers ? extractGrpcMetadata(headers) : {}, trailers };
				const hasAnswered = headers !== undefined || Object.keys(status.metadata.toJSON()).length > 0;
				resolve({
					response: (failure ? response : { ...response, payload: message }) as Received["response"],
					hasAnswered,
				});
			});
		});
	}

	async close(): Promise<void> {
		this.isClosed = true;
		for (const [client, calls] of this.clients) {
			for (const call of calls) call.cancel();
			client.close();
		}
		this.clients.clear();
	}
}
