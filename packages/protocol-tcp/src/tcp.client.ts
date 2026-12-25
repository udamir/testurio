import { connectSocket } from "./tcp.connect";
import type { TcpSocket } from "./tcp.socket";
import type { DataEncoding } from "./types";

type DataHandler = (data: Uint8Array) => void;
type MessageHandler = (msg: Uint8Array | string) => void;
type ErrorHandler = (err: Error) => void;
type EndHandler = () => void;

type HandlerType = "data" | "message" | "error" | "end";

type EventHandlers<T extends HandlerType> = T extends "data"
	? DataHandler
	: T extends "message"
		? MessageHandler
		: T extends "error"
			? ErrorHandler
			: T extends "end"
				? EndHandler
				: never;

export interface TcpClientConfig {
	timeout?: number; // Limit for the connection with its TLS handshake (ms), 0 for none. Default: 5000
	lengthFieldLength?: 0 | 1 | 2 | 4 | 8; // Length field length for length-prefixed framing (for binary encoding)
	maxLength?: number; // Maximum message length in bytes, 0 for none
	encoding?: DataEncoding; // Encoding
	delimiter?: string; // Delimiter (for UTF-8 encoding)
	tls?: boolean; // Use TLS
	ca?: string; // Certificate authorities that are trusted, as PEM text
	cert?: string; // Own certificate, as PEM text
	key?: string; // Private key of the certificate, as PEM text
	serverName?: string; // Server name for TLS verification
	insecureSkipVerify?: boolean; // Skip TLS verification. Default: false
}

export class TcpClient {
	private socket?: TcpSocket;

	private onData?: DataHandler;
	private onMessage?: MessageHandler;
	private onError?: ErrorHandler;
	private onEnd?: EndHandler;

	on<T extends HandlerType>(event: T, handler: EventHandlers<T>) {
		switch (event) {
			case "data":
				this.onData = handler as DataHandler;
				break;
			case "message":
				this.onMessage = handler as MessageHandler;
				break;
			case "error":
				this.onError = handler as ErrorHandler;
				break;
			case "end":
				this.onEnd = handler as EndHandler;
				break;
		}
	}

	/** Errors after it has resolved are given to the handler of "error" */
	async connect(host: string, port: number, cfg: TcpClientConfig = {}): Promise<void> {
		if (this.socket?.connected) throw new Error("socket is already connected");
		const { timeout = 5000, lengthFieldLength = 0, maxLength = 0, encoding = "binary", delimiter = "" } = cfg;
		const { ca, cert, key, serverName, insecureSkipVerify } = cfg;
		this.socket = await connectSocket(
			{ host, port, timeout, tls: cfg.tls ? { ca, cert, key, serverName, insecureSkipVerify } : undefined },
			{ lengthFieldLength, maxLength, encoding, delimiter },
			{
				onData: (chunk) => this.onData?.(new Uint8Array(chunk)),
				onMessage: (_, message) => this.onMessage?.(message),
				onEnd: (_, error) => {
					if (error) this.onError?.(error);
					this.onEnd?.();
				},
			}
		);
	}

	async send(data: Uint8Array): Promise<void> {
		await this.openSocket().send(data);
	}

	async write(data: Uint8Array): Promise<void> {
		await this.openSocket().write(data);
	}

	async close(): Promise<void> {
		await this.socket?.close();
	}

	private openSocket(): TcpSocket {
		if (!this.socket) throw new Error("socket not connected");
		return this.socket;
	}
}
