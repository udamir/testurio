/**
 * Checks of the messages that the user wrote, before anything of them is sent.
 */

import { status } from "@grpc/grpc-js";
import type { InvalidPart, UnknownFields } from "testurio";
import { createError, describeValue, isObject } from "testurio/internal";
import { checkMetadata } from "./metadata";
import type { GrpcMethodDefinition, GrpcSchema } from "./schema-loader";
import type { GrpcAnswer, GrpcUnaryRequestOptions } from "./types";

/** The request of the user, which always has the message in `payload` */
export function toRequest(operation: string, request: unknown): GrpcUnaryRequestOptions {
	if (isObject(request) && request.payload !== undefined) return request;
	throw shapeError(operation, request, "{ payload, metadata? }");
}

/** The answer of a mock: a message in `payload`, or a status in `code` */
export function toAnswer(operation: string, answer: unknown): GrpcAnswer {
	if (isObject(answer) && (answer.payload !== undefined || typeof answer.code === "number")) return answer;
	throw shapeError(operation, answer, "{ payload, metadata? } or { code, details? }");
}

export function isErrorStatus(answer: unknown): boolean {
	return isObject(answer) && answer.code !== undefined && answer.code !== status.OK;
}

/** For example `5 NOT_FOUND: no such user`; undefined for OK */
export function describeStatus(answer: unknown): string | undefined {
	if (!isObject(answer) || !isErrorStatus(answer)) return undefined;
	const { code, details } = answer;
	return [`${code} ${status[Number(code)] ?? "unknown status"}`, details].filter(Boolean).join(": ");
}

function shapeError(operation: string, value: unknown, expected: string): Error {
	const keys = isObject(value) ? Object.keys(value) : undefined;
	const received = keys?.length ? `an object with the keys ${keys.join(", ")}` : describeValue(value);
	return createError("ERR_GRPC_MESSAGE", {
		operation,
		expected,
		received,
		keys,
		hint: "write { payload: { ... } }.",
	});
}

/** Metadata of a request that cannot be sent */
export function checkRequest(request: unknown): InvalidPart | undefined {
	return isObject(request) ? checkMetadata("metadata", request.metadata) : undefined;
}

/** What is wrong with an answer besides its message */
export function checkAnswer(answer: unknown): InvalidPart | undefined {
	if (!isObject(answer)) return { expected: "an object { payload } or { code }", received: describeValue(answer) };
	const { code, payload, details, metadata, trailers } = answer;
	if (code !== undefined && !(Number.isInteger(code) && Number(code) >= 0)) {
		return { part: "code", expected: "a whole number, the status of gRPC", received: describeValue(code) };
	}
	if (isErrorStatus(answer) && payload !== undefined) {
		return { part: "payload", expected: `no payload next to the status ${code}`, received: describeValue(payload) };
	}
	if (code === status.OK && payload === undefined) {
		return { part: "payload", expected: "a message for the status 0", received: "undefined" };
	}
	if (details !== undefined && typeof details !== "string") {
		return { part: "details", expected: "a text", received: describeValue(details) };
	}
	return checkMetadata("metadata", metadata) ?? checkMetadata("trailers", trailers);
}

/** Compare a message with the .proto files. Throws when a field cannot be sent, and returns the unknown ones. */
export function checkFields(
	schema: GrpcSchema,
	method: GrpcMethodDefinition | undefined,
	{ operation, side, message }: { operation: string; side: "request" | "response"; message: unknown }
): UnknownFields | undefined {
	const type = method && schema.messages.of(method.path, side);
	if (!type) return undefined;
	const { invalid, unknown } = schema.messages.check(message, type);
	if (invalid) {
		const { path, expected, received } = invalid;
		const details = { operation, expected: `${expected} in ${path}`, received, field: path };
		throw createError("ERR_GRPC_MESSAGE", details);
	}
	return unknown.length > 0 ? { message: type.name, fields: unknown } : undefined;
}
