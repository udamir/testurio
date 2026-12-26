/**
 * Bodies of the web platform: FormData, URLSearchParams, Blob, File, ArrayBuffer and ReadableStream.
 * Node encodes them.
 */

import { types } from "node:util";
import { toError } from "../../utils";
import { isWebBody, type WebBody } from "../../web-values";
import { encodeError } from "./encode-error";
import type { BodyBytes } from "./wire.types";

const FORM_TYPE = "application/x-www-form-urlencoded;charset=UTF-8";
const CODEC = "http";

/** Whether a body says itself what its bytes are */
export function hasOwnType(body: unknown): boolean {
	if (!isWebBody(body)) return false;
	return body instanceof FormData || body instanceof URLSearchParams || (body instanceof Blob && body.type !== "");
}

interface EncodedWebBody {
	bytes: BodyBytes;
	contentType?: string;
}

export function encodeWebBody(body: WebBody): EncodedWebBody {
	if (types.isArrayBuffer(body)) return { bytes: new Uint8Array(body) };
	if (body instanceof URLSearchParams) return { bytes: Buffer.from(String(body)), contentType: FORM_TYPE };
	if (body instanceof ReadableStream) return { bytes: readStream(body) };
	const response = new Response(body);
	const contentType = response.headers.get("content-type") ?? undefined;
	const isKnown =
		body instanceof FormData ? contentType?.startsWith("multipart/form-data") : (contentType ?? "") === body.type;
	// Node takes another one for a text then: "[object FormData]"
	if (!isKnown) throw foreignBody(body);
	return { bytes: read(response, body), contentType };
}

function foreignBody(body: FormData | Blob): Error {
	const name = body.constructor.name;
	return encodeError(body, {
		codec: CODEC,
		reason: `this ${name} is not the one of Node`,
		hint: "run the test in the environment of Node, or send the bytes with their Content-Type.",
	});
}

/** The bytes of a stream. It can be read only once, and `retry()` sends it again. */
const streams = new WeakMap<ReadableStream, Promise<Uint8Array>>();

function readStream(stream: ReadableStream): Promise<Uint8Array> {
	const known = streams.get(stream);
	if (known) return known;
	const bytes = read(responseOf(stream), stream);
	streams.set(stream, bytes);
	return bytes;
}

function responseOf(stream: ReadableStream): Response {
	try {
		return new Response(stream);
	} catch (cause) {
		const reason = "the ReadableStream has been read already, or is locked";
		const hint = "give the body a new stream.";
		throw encodeError(stream, { codec: CODEC, reason, hint }, cause);
	}
}

function read(response: Response, body: WebBody): Promise<Uint8Array> {
	const bytes = response.arrayBuffer().then(
		(buffer) => new Uint8Array(buffer),
		(cause) => {
			const reason = `reading the body failed: ${toError(cause).message.split("\n", 1)[0]}`;
			// Node says so when a stream gives texts
			const hint =
				body instanceof ReadableStream && cause instanceof TypeError
					? "the stream has to give bytes. For texts use stream.pipeThrough(new TextEncoderStream())."
					: undefined;
			throw encodeError(body, { codec: CODEC, reason, hint }, cause);
		}
	);
	// Whoever sends it gets the error, maybe later
	bytes.catch(() => {});
	return bytes;
}
