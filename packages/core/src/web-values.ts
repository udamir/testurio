/**
 * Objects of the web platform that can be a body: how to recognize them.
 */

import { types } from "node:util";

export type WebBody = FormData | URLSearchParams | Blob | ArrayBuffer | DataView | ReadableStream;

export function isWebBody(value: unknown): value is WebBody {
	// Node loads these classes at their first use, which the usual values do not need
	if (typeof value !== "object" || value === null || Array.isArray(value) || isPlainObject(value)) return false;
	return (
		types.isArrayBuffer(value) ||
		types.isDataView(value) ||
		value instanceof FormData ||
		value instanceof URLSearchParams ||
		value instanceof Blob ||
		value instanceof ReadableStream
	);
}

/** Also of another realm, for example of a test environment */
export function isPlainObject(value: object): boolean {
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** The same bytes, not a copy */
export function bytesOf(view: ArrayBufferView): Uint8Array {
	return view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}
