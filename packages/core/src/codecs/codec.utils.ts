/**
 * The use of a codec by adapters. A codec may come from the user, so nothing that it does or
 * returns is taken for granted.
 */

import { createError } from "../errors/create-error";
import { describeValue } from "../errors/shorten";
import { CodecError } from "../errors/testurio-error";
import type { Message } from "../protocols/base/base.types";
import { toError } from "../utils";
import type { Codec, CodecOperation } from "./codec.types";

export interface CodecUse {
	/** Dispatch key of the codec, for example the topic */
	key?: string;
	/** Name of the message, for the text of an error */
	operation?: string;
}

/** Encode a value. Everything that goes wrong is ERR_ENCODE. */
export async function encodeValue(codec: Codec, value: unknown, use: CodecUse = {}): Promise<string | Uint8Array> {
	try {
		const wire: unknown = await codec.encode(value, use.key);
		if (typeof wire === "string" || wire instanceof Uint8Array) return wire;
		throw new TypeError(`encode() returned ${describeValue(wire)}, expected a string or Uint8Array`);
	} catch (error) {
		throw codecError("encode", codec, error, value).withPlace({ operation: use.operation });
	}
}

/** Decode what arrived. Everything that goes wrong is ERR_DECODE. */
export async function decodeValue(codec: Codec, wire: string | Uint8Array, use: CodecUse = {}): Promise<unknown> {
	try {
		return await codec.decode(wire, use.key);
	} catch (error) {
		throw codecError("decode", codec, error, wire);
	}
}

/** Decode a message of an async protocol. A value without a type is ERR_MESSAGE_ENVELOPE. */
export async function decodeMessage(codec: Codec, wire: string | Uint8Array, use?: CodecUse): Promise<Message> {
	const value = await decodeValue(codec, wire, use);
	if (isMessage(value)) return value;
	throw createError("ERR_MESSAGE_ENVELOPE", { codec: codec.name, actual: describeValue(value) });
}

/** Whether a decoded value has the shape of a message */
export function isMessage(value: unknown): value is Message {
	return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

function codecError(operation: CodecOperation, codec: Codec, reason: unknown, data: unknown): CodecError {
	if (reason instanceof CodecError) return reason;
	const error = toError(reason);
	return operation === "encode"
		? CodecError.encodeError(codec.name, error, data)
		: CodecError.decodeError(codec.name, error, data);
}
