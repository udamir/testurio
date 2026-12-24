import crypto from "node:crypto";
import type net from "node:net";
import tls from "node:tls";
import { toError } from "testurio";
import { createError, describeValue } from "testurio/internal";
import { FrameReader, type FramingConfig, frameMessage } from "./framing";
import type { ISocket, TcpConnectionContext } from "./types";

export type TcpSocketConfig = FramingConfig;

export interface TcpSocketCallbacks {
	/** Every chunk as it arrives */
	onData?: (chunk: Buffer) => void;
	onMessage: (socket: ISocket, message: Uint8Array | string) => void;
	/** Called once. `error` is set when the connection did not end cleanly. */
	onEnd: (socket: ISocket, error?: Error) => void;
}

/** Time that the other side has to confirm the end of the connection (ms) */
const CLOSE_LIMIT = 100;
/** Part of an incomplete message that is shown in its error (bytes) */
const SHOWN_LENGTH = 1024;

/** An open connection, on both sides: reads and writes messages and ends once. */
export class TcpSocket implements ISocket {
	readonly id: string = crypto.randomUUID();
	/** Read at once: a socket that has ended does not know its other side any more */
	readonly context: TcpConnectionContext;
	private readonly reader: FrameReader;
	private hasEnded = false;
	private closing?: Promise<void>;

	constructor(
		private readonly socket: net.Socket,
		private readonly config: TcpSocketConfig,
		private readonly callbacks: TcpSocketCallbacks
	) {
		this.context = contextOf(socket);
		this.reader = new FrameReader(config);
		socket.on("data", (chunk) => this.read(chunk));
		socket.on("end", () => {
			this.finish(this.incompleteMessage());
			this.release();
		});
		socket.on("error", (error) => this.finish(error));
		socket.on("close", () => this.finish());
	}

	get remoteAddress(): string {
		return this.context.remoteAddress;
	}

	get remotePort(): number {
		return this.context.remotePort;
	}

	get connected(): boolean {
		return !this.hasEnded && this.socket.writable;
	}

	async send(data: Uint8Array): Promise<void> {
		await this.write(frameMessage(data, this.config.lengthFieldLength, this.config.maxLength));
	}

	write(data: Uint8Array): Promise<void> {
		return new Promise((resolve, reject) => {
			if (!this.connected) return reject(createError("ERR_NOT_CONNECTED", { method: "write" }));
			this.socket.write(data, (error) => (error ? reject(error) : resolve()));
		});
	}

	/** What was written before still goes out. Resolved when the connection has gone. */
	close(): Promise<void> {
		this.finish();
		return this.release();
	}

	private read(chunk: Buffer): void {
		// What arrives after close() is thrown away. It has to be read, or the other side gets a reset.
		if (this.hasEnded) return;
		this.callbacks.onData?.(chunk);
		const { messages, error } = this.reader.push(chunk);
		for (const message of messages) {
			if (this.hasEnded) return;
			this.callbacks.onMessage(this, message);
		}
		if (error) {
			this.finish(error);
			this.socket.destroy();
		}
	}

	private finish(error?: Error): void {
		if (this.hasEnded) return;
		this.hasEnded = true;
		this.callbacks.onEnd(this, error && toError(error));
	}

	private release(): Promise<void> {
		this.closing ??= new Promise((resolve) => {
			if (this.socket.closed) return resolve();
			const limit = setTimeout(() => this.socket.destroy(), CLOSE_LIMIT);
			this.socket.once("close", () => {
				clearTimeout(limit);
				resolve();
			});
			this.socket.end();
		});
		return this.closing;
	}

	private incompleteMessage(): Error | undefined {
		const incomplete = this.hasEnded ? undefined : this.reader.end();
		if (!incomplete) return undefined;
		const { received, expected } = incomplete;
		const { encoding, lengthFieldLength } = this.config;
		const start = this.reader.rest.subarray(expected === undefined ? 0 : lengthFieldLength).subarray(0, SHOWN_LENGTH);
		return createError("ERR_FRAME_INCOMPLETE", {
			received,
			expected: expected === undefined ? undefined : ` of ${expected}`,
			actual: describeValue(encoding === "utf-8" ? start.toString() : start),
		});
	}
}

function contextOf(socket: net.Socket): TcpConnectionContext {
	const { remoteAddress = "", remotePort = 0 } = socket;
	const context: TcpConnectionContext = { remoteAddress, remotePort };
	// Without a trusted certificate anybody could claim to be the subject
	if (socket instanceof tls.TLSSocket && socket.authorized) context.certificate = socket.getPeerCertificate();
	return context;
}
