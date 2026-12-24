/**
 * gRPC Stream Protocol Adapters
 *
 * - GrpcStreamServerAdapter: the server with its connections
 * - GrpcStreamServerConnectionAdapter: one call, seen by the server
 * - GrpcStreamClientAdapter: one call, seen by the client
 *
 * A call has one of three shapes: messages in both directions, only from the server, or only from the client.
 */

import * as grpc from "@grpc/grpc-js";
import type {
	Address,
	ClientProtocolConfig,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncServerAdapter,
	Message,
	ServerProtocolConfig,
} from "testurio";
import { generateId } from "testurio";
import { createError, formatAddress } from "testurio/internal";
import { createClientCredentials, targetNameOptions } from "./credentials";
import { describeStatus } from "./message-checks";
import { createGrpcMetadata, extractGrpcMetadata } from "./metadata";
import type { GrpcMethodDefinition, GrpcSchema } from "./schema-loader";
import { type RunningServer, shutdownServer, startServer } from "./server";
import type { GrpcConnectionContext, GrpcStreamConnectParams } from "./types";

const ONE_MESSAGE = "a server stream takes only one message";
const ONE_ANSWER = "a client stream gets only one answer";

/** What both sides of a call have in common: handlers that may be set late, and the end of the call */
abstract class StreamConnection {
	private messageHandler?: (message: Message) => void;
	private closeHandler?: (reason?: DisconnectReason) => void;
	/** What arrived before the handlers were set */
	private early: Message[] = [];
	private closedFor?: DisconnectReason;
	private readonly writes = new Set<(error?: Error | null) => void>();
	/** The call has ended, nothing can be sent any more */
	protected isOver = false;

	/** @param oneofs - Groups of the received message of which the loader names the field that is set */
	constructor(
		readonly id: string,
		private readonly methodName: string,
		private readonly oneofs: readonly string[] = []
	) {}

	protected receive(data: unknown): void {
		const fields = Object(data);
		const group = this.oneofs.find((name) => fields[name]);
		const message = { type: group === undefined ? this.methodName : String(fields[group]), payload: data };
		if (this.messageHandler) this.messageHandler(message);
		else this.early.push(message);
	}

	/** Resolves when the message has been handed to the transport. No write is confirmed after the end of a call. */
	protected write(stream: Pick<grpc.ClientWritableStream<unknown>, "write">, payload: unknown): Promise<void> {
		return new Promise((resolve, reject) => {
			const settle = (error?: Error | null) => {
				if (!this.writes.delete(settle)) return;
				if (error) reject(this.notConnected(error.message, error));
				else resolve();
			};
			this.writes.add(settle);
			stream.write(payload, settle);
		});
	}

	/** Tell the end of the messages of the other side, once */
	protected reportClose(reason: DisconnectReason): void {
		if (this.closedFor) return;
		this.closedFor = reason;
		this.closeHandler?.(reason);
	}

	protected finish(reason: DisconnectReason): void {
		if (this.isOver) return;
		this.isOver = true;
		this.reportClose(reason);
		const ending = reason.error?.message || reason.message || "the call has ended";
		for (const settle of [...this.writes]) settle(new Error(ending));
	}

	protected notConnected(ending: string, cause?: unknown): Error {
		return createError("ERR_NOT_CONNECTED", { ending: `; ${ending}` }, { cause });
	}

	onMessage(handler: (message: Message) => void): void {
		this.messageHandler = handler;
		for (const message of this.early.splice(0)) handler(message);
	}

	onClose(handler: (reason?: DisconnectReason) => void): void {
		this.closeHandler = handler;
		if (this.closedFor) handler(this.closedFor);
	}

	/** Never called: every failure of a gRPC call ends it and is reported to the close handler. */
	onError(_handler: (error: Error) => void): void {}
}

// =============================================================================
// Server-Side Connection Adapter
// =============================================================================

type DuplexCall = grpc.ServerDuplexStream<unknown, unknown>;
type WritableCall = grpc.ServerWritableStream<unknown, unknown>;
type ReadableCall = grpc.ServerReadableStream<unknown, unknown>;

/** A call with the parts that its shape has */
interface ServerCall {
	call: DuplexCall | WritableCall | ReadableCall;
	/** Messages of the client */
	reader?: DuplexCall | ReadableCall;
	/** Events for the client */
	writer?: DuplexCall | WritableCall;
	/** Sends the only event and ends the call */
	answer?: grpc.sendUnaryData<unknown>;
}

/**
 * gRPC Stream Server Connection Adapter
 *
 * One call of a client. A client stream has one event, which ends the call.
 */
export class GrpcStreamServerConnectionAdapter
	extends StreamConnection
	implements IAsyncClientAdapter<GrpcConnectionContext>
{
	readonly context: GrpcConnectionContext;
	readonly forwardParams: GrpcStreamConnectParams;
	/** This side has ended the call, what still arrives was sent before the client knew it */
	private isClosing = false;
	private hasEnded = false;
	private endHandler?: () => void;

	constructor(
		private readonly parts: ServerCall,
		{ id, methodName, oneofs }: { id: string; methodName: string; oneofs?: readonly string[] }
	) {
		super(id, methodName, oneofs);
		const { call, reader, writer } = parts;
		const metadata = extractGrpcMetadata(call.metadata);
		this.context = { metadata };
		this.forwardParams = { metadata };

		if ("request" in call) this.receive(call.request);
		reader?.on("data", (data: unknown) => {
			if (!this.isClosing) this.receive(data);
		});
		reader?.on("end", () => {
			// The client gets events until this side ends the call as well
			if (writer) this.reportClose({});
			else this.handleEnd();
		});
		// Also after the end of a call without a failure
		call.on("cancelled", () =>
			this.finish(this.isClosing ? this.ownEnding : { message: "the client has cancelled it" })
		);
	}

	private get ownEnding(): DisconnectReason {
		return this.parts.answer ? { message: ONE_ANSWER } : {};
	}

	private handleEnd(): void {
		this.hasEnded = true;
		this.endHandler?.();
	}

	/** The client of a client stream has sent its last message and waits for the answer */
	onEnd(handler: () => void): void {
		this.endHandler = handler;
		if (this.hasEnded) handler();
	}

	/** A client stream ends with its first event */
	async send({ payload }: Message): Promise<void> {
		const { writer, answer } = this.parts;
		if (this.isClosing && answer) throw this.notConnected(ONE_ANSWER);
		if (!this.isConnected) throw this.notConnected("the call has ended");
		if (writer) return this.write(writer, payload);
		this.isClosing = true;
		answer?.(null, payload);
	}

	/** End the call with a status: that of `reason`, INTERNAL for an error without one, otherwise OK */
	async close({ error, code, message = error?.message ?? "" }: DisconnectReason = {}): Promise<void> {
		if (!this.isConnected) return;
		this.isClosing = true;
		const { writer, answer } = this.parts;
		const status = {
			code: code ?? (error ? grpc.status.INTERNAL : grpc.status.OK),
			details: message,
			metadata: trailersOf(error),
		};
		if (answer) {
			const missing = { code: grpc.status.CANCELLED, details: "The server has ended the call without an answer" };
			answer(status.code === grpc.status.OK ? missing : status);
		} else if (status.code === grpc.status.OK) {
			writer?.end();
			return;
		} else {
			// How @grpc/grpc-js ends a call with a status
			writer?.emit("error", Object.assign(new Error(message), status));
		}
		this.finish({});
	}

	get isConnected(): boolean {
		return !this.isOver && !this.isClosing;
	}
}

/** Those of a call of @grpc/grpc-js that a proxy has made */
function trailersOf(error: object | undefined): grpc.Metadata | undefined {
	const metadata = error && "metadata" in error ? error.metadata : undefined;
	return metadata instanceof grpc.Metadata ? createGrpcMetadata(extractGrpcMetadata(metadata)) : undefined;
}

// =============================================================================
// Server Adapter
// =============================================================================

/**
 * gRPC Stream Server Adapter
 *
 * Serves the streams of all services and creates a GrpcStreamServerConnectionAdapter for each call.
 */
export class GrpcStreamServerAdapter implements IAsyncServerAdapter {
	private running?: RunningServer;
	private connectionHandler?: (connection: IAsyncClientAdapter) => void;

	private constructor(private readonly schema: GrpcSchema) {}

	/**
	 * Create and start gRPC stream server adapter
	 */
	static async create(
		config: ServerProtocolConfig,
		{ schema, channelOptions }: { schema: GrpcSchema; channelOptions?: grpc.ChannelOptions }
	): Promise<GrpcStreamServerAdapter> {
		const adapter = new GrpcStreamServerAdapter(schema);
		adapter.running = await startServer(config, {
			services: schema.services.values(),
			channelOptions,
			handlerOf: (name, method) => adapter.handlerOf(name, method),
		});
		return adapter;
	}

	get address(): Address | undefined {
		return this.running?.address;
	}

	private handlerOf(methodName: string, method: GrpcMethodDefinition): grpc.UntypedHandleCall | undefined {
		const { path, requestStream, responseStream } = method;
		const connect = (parts: ServerCall) => {
			const { oneofs } = this.schema.messages.of(path, "request") ?? {};
			const id = generateId("grpc_");
			this.connectionHandler?.(new GrpcStreamServerConnectionAdapter(parts, { id, methodName, oneofs }));
		};
		if (requestStream && responseStream) {
			return (call: DuplexCall) => connect({ call, reader: call, writer: call });
		}
		if (responseStream) return (call: WritableCall) => connect({ call, writer: call });
		if (!requestStream) return undefined;
		return (call: ReadableCall, answer: grpc.sendUnaryData<unknown>) => connect({ call, reader: call, answer });
	}

	onConnection(handler: (connection: IAsyncClientAdapter) => void): void {
		this.connectionHandler = handler;
	}

	async stop(): Promise<void> {
		if (this.running) await shutdownServer(this.running.server);
	}
}

// =============================================================================
// Client Adapter
// =============================================================================

export interface GrpcStreamClientOptions {
	schema: GrpcSchema;
	method: GrpcMethodDefinition;
	channelOptions?: grpc.ChannelOptions;
	/** Limit in ms for the connection, and for the last messages of the server after the own end */
	timeout: number;
}

type ReadableClientCall = grpc.ClientReadableStream<unknown>;
type WritableClientCall = grpc.ClientWritableStream<unknown>;

/**
 * gRPC Stream Client Adapter
 *
 * One call to a server. It starts with the connection, that of a server stream with its first message.
 */
export class GrpcStreamClientAdapter extends StreamConnection implements IAsyncClientAdapter {
	private call?: ReadableClientCall | WritableClientCall;
	private writer?: WritableClientCall;
	private isClosing = false;
	private closeTimer?: NodeJS.Timeout;
	/** Error of a call that ended with a status other than OK */
	private failure?: Error;

	private constructor(
		private readonly client: grpc.Client,
		private readonly options: GrpcStreamClientOptions,
		{ id, metadata }: { id: string; metadata: grpc.Metadata }
	) {
		const { schema, method } = options;
		const { path, requestStream, responseStream, requestSerialize, responseDeserialize } = method;
		super(id, path.slice(path.lastIndexOf("/") + 1), schema.messages.of(path, "response")?.oneofs);
		if (requestStream && responseStream) {
			const call = client.makeBidiStreamRequest(path, requestSerialize, responseDeserialize, metadata);
			this.writer = call;
			this.follow(call);
			call.on("data", (data: unknown) => this.receive(data));
		} else if (requestStream) {
			// Its error comes with the status as well
			this.writer = client.makeClientStreamRequest(
				path,
				requestSerialize,
				responseDeserialize,
				metadata,
				(error: Error | null, data: unknown) => {
					if (!error) this.receive(data);
				}
			);
			this.follow(this.writer);
		} else {
			this.start = (payload) => {
				const call = client.makeServerStreamRequest(path, requestSerialize, responseDeserialize, payload, metadata);
				this.follow(call);
				call.on("data", (data: unknown) => this.receive(data));
			};
		}
	}

	/** Set for a server stream: its call has the only message as an argument */
	private readonly start?: (payload: unknown) => void;

	/**
	 * Create gRPC stream client adapter by connecting to server. A server that refuses the connection ends
	 * the call with UNAVAILABLE; one that does not answer is an error.
	 */
	static async create(
		{ targetAddress, tls, connectionId, connectParams }: ClientProtocolConfig,
		options: GrpcStreamClientOptions
	): Promise<GrpcStreamClientAdapter> {
		const address = formatAddress(targetAddress) ?? "";
		const { timeout, channelOptions } = options;
		const params = connectParams as GrpcStreamConnectParams | undefined;
		const metadata = createGrpcMetadata(params?.metadata);
		const credentials = createClientCredentials(tls);
		const client = new grpc.Client(address, credentials, { ...targetNameOptions(tls), ...channelOptions });
		if (!(await isReached(client, timeout > 0 ? Date.now() + timeout : Number.POSITIVE_INFINITY))) {
			client.close();
			throw createError("ERR_CONNECT_TIMEOUT", { address, timeout, phase: "connect" });
		}
		return new GrpcStreamClientAdapter(client, options, { id: connectionId ?? generateId("grpc_"), metadata });
	}

	private follow(call: ReadableClientCall | WritableClientCall): void {
		this.call = call;
		// Belongs to the same ending as "status", which follows. A listener is required.
		call.on("error", (error: Error) => {
			this.failure = error;
		});
		// Fires exactly once, after all data, for OK as well
		call.on("status", (status: grpc.StatusObject) => this.end(status));
	}

	private end({ code, details }: { code: number; details: string }): void {
		clearTimeout(this.closeTimer);
		const text = describeStatus({ code, details });
		const error = text === undefined ? undefined : (this.failure ?? Object.assign(new Error(text), { code, details }));
		this.finish({ code, message: details, error });
		this.client.close();
	}

	/** The first message of a server stream starts its call, and there is no second one */
	async send({ payload }: Message): Promise<void> {
		if (!this.isConnected) throw this.notConnected("the call has ended");
		if (this.writer) return this.write(this.writer, payload);
		if (this.call) throw this.notConnected(ONE_MESSAGE);
		this.start?.(payload);
	}

	/**
	 * End the own messages. The server may still send its last ones, until it ends the call or its time is over.
	 * A second close() does not wait for them, nor does that of a server stream.
	 */
	async close(): Promise<void> {
		if (this.isOver) return;
		if (!this.call) this.end({ code: grpc.status.OK, details: "" });
		else if (this.isClosing || !this.writer) this.call.cancel();
		else {
			this.writer.end();
			this.closeTimer = setTimeout(() => this.call?.cancel(), this.options.timeout);
		}
		this.isClosing = true;
	}

	get isConnected(): boolean {
		return !this.isOver && !this.isClosing;
	}

	get isReceiving(): boolean {
		return this.isClosing && !this.isOver;
	}
}

/** Whether a server has answered in time, also when it refuses the connection */
async function isReached(client: grpc.Client, deadline: number): Promise<boolean> {
	const channel = client.getChannel();
	const state = channel.getConnectivityState(true);
	if (state === grpc.connectivityState.READY || state === grpc.connectivityState.TRANSIENT_FAILURE) return true;
	const isInTime = await new Promise<boolean>((resolve) => {
		channel.watchConnectivityState(state, deadline, (error) => resolve(!error));
	});
	return isInTime && isReached(client, deadline);
}
