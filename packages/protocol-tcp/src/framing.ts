/**
 * Where a message starts and ends in the stream of a TCP connection.
 */

import { BufferList } from "bl";
import { createError } from "testurio/internal";
import type { DataEncoding } from "./types";

export type LengthFieldLength = 1 | 2 | 4 | 8;

export interface FramingConfig {
	lengthFieldLength: 0 | LengthFieldLength;
	/** Form in which the messages are given */
	encoding: DataEncoding;
	/** End of a message when there is no length field. Used with "utf-8" only. */
	delimiter: string;
	/** Longest message in bytes. 0 or undefined: no limit */
	maxLength?: number;
}

export interface FramingResult {
	messages: (Uint8Array | string)[];
	remainingBuffer: Buffer;
}

/** What the reader made of a chunk */
export interface ReadResult {
	messages: (Uint8Array | string)[];
	/** The message after `messages` is too large. Its end is not known, so the stream cannot be read any further. */
	error?: Error;
}

/** A message that has begun when the stream ends, in bytes without the length field */
export interface IncompleteMessage {
	received: number;
	/** Known once the length field has arrived */
	expected?: number;
}

/**
 * Read length from buffer based on field length
 */
export function readLength(buffer: Buffer, lengthFieldLength: LengthFieldLength): number {
	if (lengthFieldLength === 1) return buffer.readUInt8(0);
	if (lengthFieldLength === 2) return buffer.readUInt16BE(0);
	if (lengthFieldLength === 4) return buffer.readUInt32BE(0);
	// lengthFieldLength === 8
	const hi = buffer.readUInt32BE(0);
	const lo = buffer.readUInt32BE(4);
	return hi * 2 ** 32 + lo;
}

/**
 * Write length to buffer based on field length
 */
export function writeLength(length: number, lengthFieldLength: LengthFieldLength): Buffer {
	const header = Buffer.alloc(lengthFieldLength);
	if (lengthFieldLength === 1) header.writeUInt8(length, 0);
	else if (lengthFieldLength === 2) header.writeUInt16BE(length, 0);
	else if (lengthFieldLength === 4) header.writeUInt32BE(length, 0);
	else {
		const hi = Math.floor(length / 2 ** 32);
		const lo = length >>> 0;
		header.writeUInt32BE(hi, 0);
		header.writeUInt32BE(lo, 4);
	}
	return header;
}

/**
 * Cuts the stream of one connection into messages. Chunks are kept as they arrive and joined once,
 * when their message is complete.
 */
export class FrameReader {
	private readonly chunks = new BufferList();
	private readonly maxLength: number;
	private readonly delimiter?: Buffer;
	/** No delimiter starts before it */
	private searchFrom = 0;
	/** Length of the current message, once its field has arrived */
	private announced?: number;

	constructor(private readonly config: FramingConfig) {
		const { lengthFieldLength, encoding, delimiter, maxLength } = config;
		this.maxLength = maxLength || Number.POSITIVE_INFINITY;
		if (lengthFieldLength === 0 && encoding === "utf-8" && delimiter) this.delimiter = Buffer.from(delimiter);
	}

	/** Bytes that belong to no complete message yet, with the length field */
	get rest(): Buffer {
		return this.chunks.slice();
	}

	push(chunk: Buffer): ReadResult {
		if (chunk.length > 0) this.chunks.append(chunk);
		const messages: (Uint8Array | string)[] = [];
		try {
			for (let message = this.next(); message !== undefined; message = this.next()) messages.push(message);
		} catch (error) {
			if (error instanceof Error) return { messages, error };
			throw error;
		}
		return { messages };
	}

	/** Called at the end of the stream. undefined when no message has begun. */
	end(): IncompleteMessage | undefined {
		if (this.announced !== undefined) {
			return { received: this.chunks.length - this.config.lengthFieldLength, expected: this.announced };
		}
		return this.chunks.length > 0 ? { received: this.chunks.length } : undefined;
	}

	private next(): Uint8Array | string | undefined {
		const { lengthFieldLength } = this.config;
		if (lengthFieldLength > 0) return this.nextByLength(lengthFieldLength as LengthFieldLength);
		if (this.delimiter) return this.nextByDelimiter(this.delimiter);
		// Without framing every chunk is a message
		return this.chunks.length > 0 ? this.take(0, this.chunks.length, 0) : undefined;
	}

	private nextByLength(lengthFieldLength: LengthFieldLength): Uint8Array | string | undefined {
		if (this.announced === undefined) {
			if (this.chunks.length < lengthFieldLength) return undefined;
			const length = readLength(this.chunks.slice(0, lengthFieldLength), lengthFieldLength);
			if (length > this.maxLength) throw tooLarge(length, this.maxLength, "maxLength", "received");
			this.announced = length;
		}
		if (this.chunks.length < lengthFieldLength + this.announced) return undefined;
		const message = this.take(lengthFieldLength, this.announced, 0);
		this.announced = undefined;
		return message;
	}

	private nextByDelimiter(delimiter: Buffer): Uint8Array | string | undefined {
		const { length } = this.chunks;
		const end = this.chunks.indexOf(delimiter, this.searchFrom);
		// Without a delimiter, one that has just begun may still end a message of the longest length
		const size = end < 0 ? length - delimiter.length + 1 : end;
		if (size > this.maxLength) {
			throw tooLarge(end < 0 ? length : end, this.maxLength, "maxLength", "received");
		}
		if (end < 0) {
			this.searchFrom = Math.max(0, size);
			return undefined;
		}
		this.searchFrom = 0;
		return this.take(0, end, delimiter.length);
	}

	/** Take a message with what stands before and after it */
	private take(before: number, length: number, after: number): Uint8Array | string {
		const payload = this.chunks.slice(before, before + length);
		this.chunks.consume(before + length + after);
		return this.config.encoding === "utf-8" ? payload.toString("utf8") : bytesOf(payload);
	}
}

/**
 * Process incoming buffer and extract complete messages.
 * Returns extracted messages and remaining buffer. For a stream use a FrameReader, which does not read
 * the remaining bytes again.
 */
export function processIncomingBuffer(buffer: Buffer, config: FramingConfig): FramingResult {
	const reader = new FrameReader(config);
	const { messages, error } = reader.push(buffer);
	if (error) throw error;
	return { messages, remainingBuffer: reader.rest };
}

/**
 * Frame a message for sending (add length prefix if configured)
 *
 * @param maxLength - Longest message in bytes, 0 for no limit
 */
export function frameMessage(data: Uint8Array, lengthFieldLength: 0 | LengthFieldLength, maxLength = 0): Buffer {
	const payload = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	checkSize(payload.length, maxLength);
	if (lengthFieldLength === 0) return payload;
	const largest = Math.min(2 ** (8 * lengthFieldLength) - 1, Number.MAX_SAFE_INTEGER);
	if (payload.length > largest) throw tooLarge(payload.length, largest, "lengthFieldLength", "sent");
	return Buffer.concat([writeLength(payload.length, lengthFieldLength), payload]);
}

/** What goes over the wire for an encoded message */
export function encodeFrame(data: string | Uint8Array, config: FramingConfig): Buffer {
	const { lengthFieldLength, delimiter, maxLength = 0 } = config;
	if (lengthFieldLength > 0) {
		return frameMessage(typeof data === "string" ? Buffer.from(data) : data, lengthFieldLength, maxLength);
	}
	const end = Buffer.from(delimiter);
	const frame = typeof data === "string" ? Buffer.from(data + delimiter) : Buffer.concat([data, end]);
	checkSize(frame.length - end.length, maxLength);
	return frame;
}

function checkSize(size: number, maxLength: number): void {
	if (maxLength > 0 && size > maxLength) throw tooLarge(size, maxLength, "maxLength", "sent");
}

function tooLarge(size: number, limit: number, limitName: string, direction: "sent" | "received"): Error {
	return createError("ERR_FRAME_TOO_LARGE", { size, limit, limitName, direction });
}

/** The same bytes without the class Buffer, which codecs do not expect */
function bytesOf(buffer: Buffer): Uint8Array {
	return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
