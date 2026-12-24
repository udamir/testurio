/**
 * gRPC Metadata Utilities
 *
 * Metadata as plain objects: one value is a text, several are a list, and names that end with `-bin` have Buffers.
 */

import * as grpc from "@grpc/grpc-js";
import { describeValue, isObject } from "testurio/internal";
import type { GrpcMetadataObject } from "./types";

/** Headers of the transport that grpc-js leaves in the metadata */
const TRANSPORT = /^(?:content-type|date|te|grpc-(?!.*-bin$).+)$/;

/**
 * Metadata of a call as a plain object. Repeated text values arrive as one text, joined by ", ":
 * HTTP/2 regards both forms as the same.
 */
export function extractGrpcMetadata(metadata: grpc.Metadata): GrpcMetadataObject {
	const result: GrpcMetadataObject = {};
	for (const [name, values] of Object.entries(metadata.toJSON())) {
		if (!TRANSPORT.test(name)) result[name] = values.length === 1 ? values[0] : values;
	}
	return result;
}

/**
 * Create gRPC Metadata from a plain object. Every call has its own user agent, so that of a client is not passed on.
 */
export function createGrpcMetadata(metadata: Readonly<Record<string, unknown>> = {}): grpc.Metadata {
	const result = new grpc.Metadata();
	for (const [name, value] of Object.entries(metadata)) {
		if (name.toLowerCase() === "user-agent") continue;
		for (const item of [value].flat()) if (item !== undefined) result.add(name, item as grpc.MetadataValue);
	}
	return result;
}

export interface InvalidMetadata {
	part: string;
	expected: string;
	received: string;
	cause?: unknown;
}

/** @param part - `metadata` or `trailers`, for the message */
export function checkMetadata(part: string, metadata: unknown): InvalidMetadata | undefined {
	if (metadata === undefined) return undefined;
	if (!isObject(metadata)) return { part, expected: "an object", received: describeValue(metadata) };
	for (const [name, value] of Object.entries(metadata)) {
		const wrong = {
			part: `${part}.${name}`,
			expected: 'a text that HTTP allows, a Buffer when the name ends with "-bin", or a list of them',
			received: describeValue({ [name]: value }),
		};
		const values = [value].flat().filter((item) => item !== undefined);
		if (!values.every((item) => typeof item === "string" || Buffer.isBuffer(item))) return wrong;
		try {
			createGrpcMetadata({ [name]: value });
		} catch (cause) {
			return { ...wrong, cause };
		}
	}
	return undefined;
}
