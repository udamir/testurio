/**
 * Bodies of the web platform: FormData, URLSearchParams, Blob, File, ArrayBuffer, DataView and ReadableStream.
 * Node encodes them.
 */

import { types } from "node:util";
import { CodecError } from "../../errors/testurio-error";
import { toError } from "../../utils";
import { bytesOf, isWebBody, type WebBody } from "../../web-values";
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
	if (types.isDataView(body)) return { bytes: bytesOf(body) };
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
/** What ends the reading of a stream, by its bytes */
const readings = new WeakMap<Promise<Uint8Array>, AbortController>();

function readStream(stream: ReadableStream): Promise<Uint8Array> {
	const known = streams.get(stream);
	if (known) return known;
	const reading = new AbortController();
	const { body } = responseOf(stream);
	const source = (body ?? stream).pipeThrough(new TransformStream(), { signal: reading.signal });
	const bytes = read(new Response(source), stream);
	streams.set(stream, bytes);
	readings.set(bytes, reading);
	return bytes;
}

/** Cancels a stream whose bytes nobody needs any more; undefined when they do not come from one */
export function stopOf(bytes: Promise<Uint8Array>): (() => void) | undefined {
	const reading = readings.get(bytes);
	if (!reading) return undefined;
	return () => {
		const reason = "reading the ReadableStream was stopped, because its request had ended";
		const hint = "give each request a stream of its own, or more time.";
		reading.abort(encodeError(new ReadableStream(), { codec: CODEC, reason, hint }));
	};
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
			if (cause instanceof CodecError) throw cause;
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
