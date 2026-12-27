/**
 * Bodies: bytes on the connection, values for the hooks of the user.
 */

import { isUtf8 } from "node:buffer";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { toError } from "../../utils";
import { bytesOf, isWebBody } from "../../web-values";
import { encodeError, findLost } from "./encode-error";
import { encodeWebBody } from "./web-body";
import type { BodyBytes, WireBody } from "./wire.types";

const JSON_TYPE = "application/json";
const BYTES_TYPE = "application/octet-stream";

const UNCOMPRESS: Record<string, (bytes: Uint8Array) => Promise<Uint8Array>> = {
	gzip: promisify<Uint8Array, Uint8Array>(zlib.gunzip),
	"x-gzip": promisify<Uint8Array, Uint8Array>(zlib.gunzip),
	deflate: promisify<Uint8Array, Uint8Array>(zlib.inflate),
	br: promisify<Uint8Array, Uint8Array>(zlib.brotliDecompress),
	zstd: promisify<Uint8Array, Uint8Array>(zlib.zstdDecompress),
};

const decoder = new TextDecoder();

/** Read a body to its end. It rejects when the connection breaks before. */
export async function readBody(body: WireBody | undefined): Promise<Uint8Array | undefined> {
	if (!(body instanceof Readable)) return body;
	// buffer() of node:stream/consumers takes a detour through a Blob, which costs a third of a small request
	const parts: Uint8Array[] = [];
	for await (const part of body) parts.push(part);
	return Buffer.concat(parts);
}

function encodings(contentEncoding = ""): string[] {
	const names = contentEncoding.split(",").map((name) => name.trim().toLowerCase());
	return names.filter((name) => name !== "" && name !== "identity");
}

/** undefined when the encoding is not known or the bytes are broken */
export async function uncompress(bytes: Uint8Array, contentEncoding?: string): Promise<Uint8Array | undefined> {
	let plain = bytes;
	try {
		for (const encoding of encodings(contentEncoding).reverse()) plain = await UNCOMPRESS[encoding](plain);
		return plain;
	} catch {
		return undefined;
	}
}

type BodyKind = "json" | "text" | "bytes";

function kindOf(contentType: string): BodyKind {
	const type = contentType.split(";", 1)[0].trim().toLowerCase();
	if (type === JSON_TYPE || type === "text/json" || type.endsWith("+json")) return "json";
	if (
		type.startsWith("text/") ||
		type.endsWith("+xml") ||
		/^application\/(xml|javascript|x-www-form-urlencoded)$/.test(type)
	)
		return "text";
	return "bytes";
}

export interface BodyHeaders {
	contentType?: string;
	/** Bytes that are still compressed stay bytes */
	contentEncoding?: string;
}

/**
 * The value of a body for hooks: JSON is parsed, or a string when it is broken; text is a string,
 * everything else bytes. No bytes are undefined. Without a type it is JSON or text, if it can be read as such.
 */
export function parseBody(bytes: Uint8Array | undefined, { contentType, contentEncoding }: BodyHeaders): unknown {
	if (!bytes || bytes.length === 0) return undefined;
	// Hooks get a plain array of bytes, not a Buffer
	const plain = () => new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
	if (encodings(contentEncoding).length > 0) return plain();
	const kind = contentType === undefined ? (isUtf8(bytes) ? "json" : "bytes") : kindOf(contentType);
	if (kind === "bytes") return plain();
	const text = decoder.decode(bytes);
	if (kind === "text") return text;
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

export interface EncodedBody {
	bytes?: BodyBytes;
	/** The type of the bytes when the user gave none */
	contentType?: string;
}

/**
 * The bytes of a body of the user. undefined is no body, null is JSON null. A string is sent as it is
 * when its type is not JSON; without a type it is JSON as well. Typed arrays and a DataView are bytes.
 */
export function encodeBody(body: unknown, contentType?: string): EncodedBody {
	if (body === undefined) return {};
	if (ArrayBuffer.isView(body)) return { bytes: bytesOf(body), contentType: contentType ?? BYTES_TYPE };
	if (typeof body === "string") {
		if (contentType !== undefined && kindOf(contentType) !== "json") return { bytes: Buffer.from(body), contentType };
	} else if (isWebBody(body)) {
		const { bytes, contentType: own = BYTES_TYPE } = encodeWebBody(body);
		return { bytes, contentType: contentType ?? own };
	}
	const json = toJson(body);
	return json === undefined ? {} : { bytes: Buffer.from(json), contentType: contentType ?? JSON_TYPE };
}

/** undefined for functions and symbols, they have no JSON */
function toJson(body: unknown): string | undefined {
	let json: string | undefined;
	try {
		json = JSON.stringify(body);
	} catch (cause) {
		throw encodeError(body, { reason: toError(cause).message.split("\n", 1)[0] }, cause);
	}
	const lost = json?.includes("{}") && typeof body !== "string" ? findLost(body) : undefined;
	if (lost) throw encodeError(body, lost);
	return json;
}
