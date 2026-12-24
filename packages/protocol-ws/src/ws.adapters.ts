/**
 * WebSocket Protocol Adapters
 *
 * Server and client adapters for WebSocket protocol.
 */

import { once } from "node:events";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import {
	type Address,
	type ClientProtocolConfig,
	type Codec,
	CodecError,
	type DisconnectReason,
	defaultJsonCodec,
	generateId,
	type IAsyncClientAdapter,
	type IAsyncServerAdapter,
	type Message,
	type ServerProtocolConfig,
	toError,
} from "testurio";
import { checkTls, createError, encodeValue } from "testurio/internal";
import { WebSocket, WebSocketServer } from "ws";
import { closeFrame, endingOf, faultOf } from "./ending";
import {
	addressText,
	connectError,
	connectRequest,
	contextOf,
	ForwardedHandshake,
	forwardedHandshake,
	refusedHandshake,
} from "./handshake";
import type { WsConnectionContext, WsConnectParams } from "./types";

const DEFAULT_TIMEOUT = 5000;
/** The default of ws */
const DEFAULT_MAX_LENGTH = 100 * 1024 * 1024;

/** ws ends a connection when the other side does not answer the close frame in this time (ms). Not in its types. */
const GRACE_PERIOD = { closeTimeout: 500 };

/** Options of the protocol that its connections need */
export interface WsAdapterOptions {
	codec?: Codec;
	/** Limit for opening a connection in ms, 0 for none */
	timeout?: number;
	protocols?: string | string[];
	/** Limit for a message in bytes, 0 for none */
	maxLength?: number;
}

/** The first subprotocol of a client that the server has, too */
function chooseProtocol(offered: Set<string>, own: string[]): string | false {
	return [...offered].find((name) => own.includes(name)) ?? false;
}

function refuseRequest(_: http.IncomingMessage, response: http.ServerResponse): void {
	response.writeHead(426, { Connection: "Upgrade", Upgrade: "websocket" }).end();
}

/**
 * WebSocket Server Adapter
 * Owns a running server, itself owned by the component
 */
export class WsServerAdapter implements IAsyncServerAdapter {
	private connectionHandler?: (connection: IAsyncClientAdapter) => void;
	private connectionCounter = 0;

	private constructor(
		readonly address: Address,
		private readonly server: http.Server | https.Server,
		private readonly webSockets: WebSocketServer,
		/** Also those that have not finished their handshake */
		private readonly sockets: ReadonlySet<Socket>,
		options: WsAdapterOptions
	) {
		webSockets.on("connection", (socket, request) => {
			const accepted = {
				context: contextOf(request, socket.protocol),
				forwardParams: forwardedHandshake(request, socket.protocol),
			};
			const connection = new WsClientAdapter(socket, `ws-${++this.connectionCounter}`, options, accepted);
			this.connectionHandler?.(connection);
		});
	}

	/**
	 * Create and start WebSocket server adapter
	 */
	static async create(config: ServerProtocolConfig, options: WsAdapterOptions = {}): Promise<WsServerAdapter> {
		const { host, port, path } = config.listenAddress;
		const tls = checkTls(config.tls, { server: true });
		const server = tls
			? https.createServer({ cert: tls.cert, key: tls.key, ca: tls.ca }, refuseRequest)
			: http.createServer(refuseRequest);
		const sockets = new Set<Socket>();
		server.on("connection", (socket: Socket) => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
		});

		try {
			server.listen({ host, port });
			await once(server, "listening");
		} catch (cause) {
			const details = { address: addressText({ host, port }), reason: toError(cause).message };
			throw createError("ERR_COMPONENT_START", details, { cause });
		}

		const { maxLength = DEFAULT_MAX_LENGTH, protocols } = options;
		const webSockets = new WebSocketServer({
			...GRACE_PERIOD,
			server,
			maxPayload: maxLength,
			...(protocols !== undefined && {
				handleProtocols: (offered: Set<string>) => chooseProtocol(offered, [protocols].flat()),
			}),
		});
		// A server that listens on a port has an address object
		const { port: boundPort } = server.address() as AddressInfo;
		const address = { host, port: boundPort, ...(path !== undefined && { path }) };
		return new WsServerAdapter(address, server, webSockets, sockets, options);
	}

	onConnection(handler: (connection: IAsyncClientAdapter) => void): void {
		this.connectionHandler = handler;
	}

	async stop(): Promise<void> {
		const stopped = new Promise<void>((resolve) => {
			this.server.close(() => resolve());
		});
		await new Promise<void>((resolve) => {
			this.webSockets.close(() => resolve());
			for (const socket of this.webSockets.clients) socket.close();
		});
		for (const socket of this.sockets) socket.destroy();
		await stopped;
	}
}

/** What the other side did, for the handler of the same name */
type Arrival =
	| { type: "message"; message: Message }
	| { type: "error"; error: Error }
	| { type: "close"; reason: DisconnectReason };

/** What a server knows about a connection that it has accepted */
interface AcceptedConnection {
	context: WsConnectionContext;
	forwardParams: ForwardedHandshake;
}

/**
 * WebSocket Client Adapter
 * Wraps an open WebSocket, itself owned by the component.
 * Used for both client connections and server-side connections
 */
export class WsClientAdapter implements IAsyncClientAdapter<WsConnectionContext> {
	private readonly codec: Codec;
	/** What arrived before its handler was set */
	private readonly early: Arrival[] = [];
	/** Resolved when the messages that are being decoded have been passed on. Not set when there are none. */
	private decoding?: Promise<void>;
	private isClosing = false;
	private fault?: Error;

	private messageHandler?: (message: Message) => void;
	private closeHandler?: (reason: DisconnectReason) => void;
	private errorHandler?: (error: Error) => void;

	constructor(
		private readonly socket: WebSocket,
		readonly id: string,
		{ codec = defaultJsonCodec, maxLength = DEFAULT_MAX_LENGTH }: WsAdapterOptions = {},
		private readonly accepted?: AcceptedConnection
	) {
		this.codec = codec;
		// The other side may send at once. Its messages stay in the network until onMessage() is called.
		socket.pause();

		socket.on("message", (data) => {
			// ws gives a Buffer unless its binaryType is changed
			this.arrive(this.decode(data as Buffer));
		});
		socket.on("error", (error) => {
			this.fault = faultOf(error, maxLength);
			// The end of a client is no failure for a server, so this one has to be told separately
			if (accepted) this.arrive({ type: "error", error: this.fault });
		});
		socket.on("close", (code, text) => {
			this.arrive({ type: "close", reason: endingOf(code, text, this.fault, this.isClosing) });
		});
	}

	/**
	 * Create WebSocket client adapter by connecting to server
	 */
	static async create(config: ClientProtocolConfig, options: WsAdapterOptions = {}): Promise<WsClientAdapter> {
		const { targetAddress, connectionId = generateId("ws_") } = config;
		const { maxLength = DEFAULT_MAX_LENGTH, protocols = [] } = options;
		const timeout = config.timeouts?.connectionTimeout ?? options.timeout ?? DEFAULT_TIMEOUT;
		const params = config.connectParams as WsConnectParams | ForwardedHandshake | undefined;
		const tls = checkTls(config.tls);
		const address = addressText(targetAddress);
		const request = connectRequest(targetAddress, params, { isSecure: !!tls, protocols: [protocols].flat() });
		// The client of a proxy has its subprotocol already
		const agreed = params instanceof ForwardedHandshake ? params.protocols[0] : undefined;

		return new Promise((resolve, reject) => {
			const socket = new WebSocket(request.url, request.protocols, {
				...GRACE_PERIOD,
				headers: request.headers,
				maxPayload: maxLength,
				...(tls && {
					ca: tls.ca,
					cert: tls.cert,
					key: tls.key,
					servername: tls.serverName,
					rejectUnauthorized: !tls.insecureSkipVerify,
				}),
			});
			const fail = (error: Error) => {
				clearTimeout(timer);
				reject(error);
				socket.terminate();
			};
			const onError = (error: Error) => fail(connectError(error, address));
			// ws has a limit for the silence of the server only, not for the whole handshake
			const timer =
				timeout > 0
					? setTimeout(() => fail(createError("ERR_CONNECT_TIMEOUT", { address, timeout })), timeout)
					: undefined;

			socket.on("error", onError);
			socket.on("unexpected-response", (_, response) => fail(refusedHandshake(response, address)));
			socket.on("open", () => {
				if (agreed !== undefined && socket.protocol !== agreed) {
					const reason = `it chose the subprotocol "${socket.protocol}", but the client has got "${agreed}"`;
					const hint = `set the option "protocols" of the proxy to "${socket.protocol}".`;
					fail(createError("ERR_CONNECT", { address, reason, hint }));
					return;
				}
				clearTimeout(timer);
				socket.off("error", onError);
				resolve(new WsClientAdapter(socket, connectionId, options));
			});
		});
	}

	get context(): WsConnectionContext | undefined {
		return this.accepted?.context;
	}

	get forwardParams(): unknown {
		return this.accepted?.forwardParams;
	}

	get isConnected(): boolean {
		return this.socket.readyState === WebSocket.OPEN;
	}

	async send(message: Message): Promise<void> {
		const encoded = this.encode(message);
		const wire = encoded instanceof Promise ? await encoded : encoded;
		if (!this.isConnected) throw createError("ERR_NOT_CONNECTED", { method: "send", operation: message.type });
		this.socket.send(wire);
	}

	async close(reason: DisconnectReason = {}): Promise<void> {
		const frame = closeFrame(reason);
		this.isClosing = true;
		// The answer to the close frame has to be read
		this.socket.resume();
		if (frame) this.socket.close(frame.code, frame.text);
		else this.socket.terminate();
	}

	onMessage(handler: (message: Message) => void): void {
		this.messageHandler = handler;
		this.passEarly();
		// Reading starts after the running code, which can set the other handlers
		this.socket.resume();
	}

	onClose(handler: (reason?: DisconnectReason) => void): void {
		this.closeHandler = handler;
		this.passEarly();
	}

	onError(handler: (error: Error) => void): void {
		this.errorHandler = handler;
		this.passEarly();
	}

	/** encodeValue() always answers later, which slows a stream down. So it only checks what is late or wrong. */
	private encode(message: Message): string | Uint8Array | Promise<string | Uint8Array> {
		const { name, wireFormat } = this.codec;
		let encode: () => string | Uint8Array | Promise<string | Uint8Array>;
		try {
			const wire = this.codec.encode(message);
			if (typeof wire === "string" || wire instanceof Uint8Array) return wire;
			encode = () => wire;
		} catch (error) {
			encode = () => {
				throw error;
			};
		}
		return encodeValue({ name, wireFormat, encode, decode: this.codec.decode }, message, { operation: message.type });
	}

	private decode(data: Buffer): Arrival | Promise<Arrival> {
		// The component checks that it is a message
		const readable = (value: unknown): Arrival => ({ type: "message", message: value as Message });
		const unreadable = (reason: unknown): Arrival => {
			const isKnown = reason instanceof CodecError;
			return {
				type: "error",
				error: isKnown ? reason : CodecError.decodeError(this.codec.name, toError(reason), data),
			};
		};
		try {
			const value: unknown = this.codec.decode(
				this.codec.wireFormat === "text" ? data.toString() : new Uint8Array(data)
			);
			return value instanceof Promise ? value.then(readable, unreadable) : readable(value);
		} catch (error) {
			return unreadable(error);
		}
	}

	/** Pass on what has arrived: at once, or in its order behind messages that are still being decoded */
	private arrive(arrival: Arrival | Promise<Arrival>): void {
		if (!this.decoding && !(arrival instanceof Promise)) {
			this.pass(arrival);
			return;
		}
		const decoding = Promise.resolve(this.decoding)
			.then(() => arrival)
			.then((decoded) => {
				if (this.decoding === decoding) this.decoding = undefined;
				this.pass(decoded);
			});
		this.decoding = decoding;
	}

	private pass(arrival: Arrival): void {
		if (this.early.length > 0 || !this.handle(arrival)) this.early.push(arrival);
	}

	private passEarly(): void {
		while (this.early.length > 0 && this.handle(this.early[0])) this.early.shift();
	}

	/** @returns false when there is no handler yet */
	private handle(arrival: Arrival): boolean {
		switch (arrival.type) {
			case "message":
				this.messageHandler?.(arrival.message);
				return this.messageHandler !== undefined;
			case "error":
				this.errorHandler?.(arrival.error);
				return this.errorHandler !== undefined;
			case "close":
				this.closeHandler?.(arrival.reason);
				return this.closeHandler !== undefined;
		}
	}
}
