/**
 * TCP Protocol Adapters (v3 Design)
 *
 * Server and client adapters for TCP protocol.
 */

import crypto from "node:crypto";
import type {
	Address,
	ClientProtocolConfig,
	Codec,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncServerAdapter,
	Message,
	ServerProtocolConfig,
	TlsConfig,
} from "testurio";
import { defaultJsonCodec, TesturioError } from "testurio";
import {
	checkTls,
	connectionError,
	createError,
	DEFAULT_TIMEOUTS,
	decodeMessage,
	encodeValue,
	toError,
} from "testurio/internal";
import { encodeFrame, type FramingConfig } from "./framing";
import { connectSocket } from "./tcp.connect";
import { TcpServer } from "./tcp.server";
import type { ISocket, TcpConnectionContext, TcpProtocolOptions } from "./types";

/** The reader gives messages in the form that the codec wants */
function framingOf(options: TcpProtocolOptions): FramingConfig {
	const { lengthFieldLength = 0, delimiter = "\n", maxLength = 0, codec = defaultJsonCodec } = options;
	return { lengthFieldLength, delimiter, maxLength, encoding: codec.wireFormat === "binary" ? "binary" : "utf-8" };
}

/** Values for a handler. Those that come before it is set wait for it. */
class Inbox<T> {
	private readonly early: T[] = [];
	private handler?: (value: T) => void;

	setHandler(handler: (value: T) => void): void {
		this.handler = handler;
		for (const value of this.early.splice(0)) handler(value);
	}

	push(value: T): void {
		if (this.handler) this.handler(value);
		else this.early.push(value);
	}
}

/**
 * TCP Server Adapter
 * Wraps TcpServer instance, owned by component
 */
export class TcpServerAdapter implements IAsyncServerAdapter {
	private readonly newConnections = new Inbox<IAsyncClientAdapter>();
	private readonly connections = new Map<string, TcpClientAdapter>();
	private serverErrorHandler?: (error: Error) => void;
	private lastError?: Error;

	private constructor(
		private readonly server: TcpServer,
		private listening: Address
	) {}

	/**
	 * Get the last error that occurred on this adapter
	 */
	get error(): Error | undefined {
		return this.lastError;
	}

	/** Address on which the server really listens */
	get address(): Address {
		return this.listening;
	}

	/**
	 * Create and start TCP server adapter
	 */
	static async create(
		{ listenAddress, tls: tlsConfig }: ServerProtocolConfig,
		options: TcpProtocolOptions = {}
	): Promise<TcpServerAdapter> {
		const { host, port } = listenAddress;
		const tls = checkTls(tlsConfig, { server: true });
		const server = new TcpServer();
		const adapter = new TcpServerAdapter(server, { host, port });

		server.on("connection", (socket) => {
			const connection = new TcpClientAdapter(socket.id, options, socket);
			adapter.connections.set(socket.id, connection);
			adapter.newConnections.push(connection);
		});
		server.on("message", (socket, data) => adapter.connections.get(socket.id)?._handleMessage(data));
		server.on("disconnect", (socket, error) => {
			const connection = adapter.connections.get(socket.id);
			adapter.connections.delete(socket.id);
			// A server does not mind how its clients leave, but it does mind what they send
			if (error instanceof TesturioError) connection?._handleError(error);
			connection?._handleEnd(error);
		});
		server.on("error", (error, socket) => {
			adapter.lastError = error;
			if (!socket) adapter.serverErrorHandler?.(error);
		});

		try {
			await server.listen(host, port, {
				...framingOf(options),
				tls: tls !== undefined,
				cert: tls?.cert,
				key: tls?.key,
				ca: tls?.ca,
				// Asked for, but not needed: the context tells whether the client has one
				requestCert: tls?.ca !== undefined,
			});
			adapter.listening = { host, port: server.address?.port ?? port };
		} catch (cause) {
			throw connectionError({ address: listenAddress, cause, config: undefined });
		}
		return adapter;
	}

	onConnection(handler: (connection: IAsyncClientAdapter) => void): void {
		this.newConnections.setHandler(handler);
	}

	/**
	 * Register server error handler for errors occurring at the server level
	 */
	onError(handler: (error: Error) => void): void {
		this.serverErrorHandler = handler;
	}

	async stop(): Promise<void> {
		await this.server.close();
	}
}

/**
 * TCP Client Adapter
 * One connection, owned by component
 * Used for both client connections and server-side connections
 */
export class TcpClientAdapter implements IAsyncClientAdapter<TcpConnectionContext> {
	private readonly codec: Codec<string | Uint8Array>;
	private readonly framing: FramingConfig;
	private readonly messages = new Inbox<Message>();
	private readonly errors = new Inbox<Error>();
	private readonly endings = new Inbox<DisconnectReason>();
	/** Messages are decoded one after another, and the end is reported behind them */
	private work: Promise<void> = Promise.resolve();
	private closeReason?: DisconnectReason;
	private lastError?: Error;

	constructor(
		readonly id: string,
		options: TcpProtocolOptions,
		private socket?: ISocket
	) {
		this.codec = options.codec ?? defaultJsonCodec;
		this.framing = framingOf(options);
	}

	/**
	 * Get the last error that occurred on this adapter
	 */
	get error(): Error | undefined {
		return this.lastError;
	}

	/** The other side of the connection, for matchers */
	get context(): TcpConnectionContext | undefined {
		return this.socket?.context;
	}

	/**
	 * Create TCP client adapter by connecting to server
	 */
	static async create(config: ClientProtocolConfig, options: TcpProtocolOptions = {}): Promise<TcpClientAdapter> {
		const { host, port } = config.targetAddress;
		const adapter = new TcpClientAdapter(config.connectionId ?? `client-${crypto.randomUUID()}`, options);
		const timeout = config.timeouts?.connectionTimeout ?? options.timeout ?? DEFAULT_TIMEOUTS.connectionTimeout;
		adapter.socket = await connectSocket({ host, port, timeout, tls: clientTls(config, options) }, adapter.framing, {
			onMessage: (_, data) => adapter._handleMessage(data),
			onEnd: (_, error) => adapter._handleEnd(error),
		});
		return adapter;
	}

	async send(message: Message): Promise<void> {
		const wire = await encodeValue(this.codec, message, { operation: message.type });
		const frame = encodeFrame(wire, this.framing);
		if (!this.socket?.connected) {
			throw createError("ERR_NOT_CONNECTED", { method: "send", operation: message.type });
		}
		try {
			await this.socket.write(frame);
		} catch (cause) {
			const awaited = `the end of send("${message.type}")`;
			throw createError("ERR_CONNECTION_CLOSED", { awaited, reason: toError(cause).message }, { cause });
		}
	}

	/**
	 * TCP cannot tell the other side a reason. It is given to the own handler only.
	 * The other side is not waited for, stop() of the server does that.
	 */
	async close(reason?: DisconnectReason): Promise<void> {
		this.closeReason ??= reason;
		this.socket?.close();
	}

	get isConnected(): boolean {
		return this.socket?.connected ?? false;
	}

	onMessage(handler: (message: Message) => void): void {
		this.messages.setHandler(handler);
	}

	onClose(handler: (reason?: DisconnectReason) => void): void {
		this.endings.setHandler(handler);
	}

	onError(handler: (error: Error) => void): void {
		this.errors.setHandler(handler);
	}

	/** Internal: handle incoming message data */
	_handleMessage(data: string | Uint8Array): void {
		// An empty line between two messages is no message
		if (data.length === 0 && this.framing.lengthFieldLength === 0) return;
		this.work = this.decode(data, this.work);
	}

	/** Internal: handle an error that is no ending */
	_handleError(error: Error): void {
		this.lastError = error;
		this.work = this.work.then(() => this.errors.push(error));
	}

	/** Internal: handle the end of the connection */
	_handleEnd(error?: Error): void {
		if (error) this.lastError = error;
		this.work = this.work.then(() => this.endings.push(error ? { error } : (this.closeReason ?? {})));
	}

	private async decode(data: string | Uint8Array, earlier: Promise<void>): Promise<void> {
		await earlier;
		try {
			this.messages.push(await decodeMessage(this.codec, data));
		} catch (error) {
			this.lastError = toError(error);
			this.errors.push(this.lastError);
		}
	}
}

/** TLS of the component, or of the protocol when the component has none */
function clientTls(config: ClientProtocolConfig, options: TcpProtocolOptions): TlsConfig | undefined {
	const tls = checkTls(config.tls ?? (options.tls ? { enabled: true } : undefined));
	const { serverName, insecureSkipVerify } = options;
	return tls && { serverName, insecureSkipVerify, ...tls };
}
