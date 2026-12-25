/**
 * The end of a WebSocket connection, RFC 6455 7.4: close frames of the test, and what the other side told.
 */

import { type DisconnectReason, type InvalidPart, TransportError } from "testurio";
import { createError, describeValue } from "testurio/internal";

/** No close frame arrived. It is never sent. */
const BROKEN = 1006;
/** The close frame had no code. It is never sent. */
const NO_CODE = 1005;
const TOO_LARGE = 1009;
const SERVER_ERROR = 1011;

/** A close frame has room for 125 bytes, two of them are the code */
const MAX_TEXT_BYTES = 123;

export interface CloseFrame {
	code?: number;
	text?: string;
}

function canSend(code: unknown): code is number {
	if (typeof code !== "number" || !Number.isInteger(code)) return false;
	return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
}

/** What fits into a close frame, without half a character at its end */
function cut(text: string): string {
	return new TextDecoder().decode(Buffer.from(text).subarray(0, MAX_TEXT_BYTES), { stream: true });
}

/** What of the reason cannot be sent */
export function invalidClose({ code, message, error }: DisconnectReason): InvalidPart | undefined {
	if (code === BROKEN && error) return undefined;
	if (code !== undefined && !canSend(code)) {
		const expected = "a close code from 1000 to 1003, 1007 to 1014 or 3000 to 4999";
		return { part: "code", expected, received: describeValue(code) };
	}
	const size = Buffer.byteLength(message ?? "");
	if (size <= MAX_TEXT_BYTES) return undefined;
	return { part: "message", expected: `a text of at most ${MAX_TEXT_BYTES} bytes`, received: `${size} bytes` };
}

/** The frame that tells the other side a reason. undefined when a broken connection shall break there as well. */
export function closeFrame(reason: DisconnectReason): CloseFrame | undefined {
	const { code, message, error } = reason;
	if (code === BROKEN && error) return undefined;
	if (code === undefined && message === undefined) {
		return error ? { code: SERVER_ERROR, text: cut(error.message.split("\n")[0]) } : {};
	}
	const invalid = invalidClose(reason);
	if (invalid) {
		const { part, expected, received } = invalid;
		const place = { method: "disconnect", owner: "a WebSocket connection", argument: `reason.${part}` };
		throw createError("ERR_INVALID_ARGUMENT", { ...place, expected, received });
	}
	return { code: code ?? 1000, text: message };
}

/**
 * @param fault - What was wrong with the data of the other side
 * @param isOwn - This side has closed the connection
 */
export function endingOf(code: number, text: Buffer, fault: Error | undefined, isOwn: boolean): DisconnectReason {
	if (fault) return { code: isTooLarge(fault) ? TOO_LARGE : code, error: fault };
	if (code === NO_CODE) return {};
	if (code === BROKEN && !isOwn) {
		const message = "the connection broke without a close frame (1006)";
		return { code, error: new TransportError(message, { code: "ERR_CONNECTION_CLOSED", details: {} }) };
	}
	return { code, message: text.toString() || undefined };
}

function isTooLarge(error: Error): boolean {
	return "code" in error && error.code === "ERR_FRAME_TOO_LARGE";
}

/** ws ends the connection after such an error */
export function faultOf(error: Error, maxLength: number): Error {
	if (!("code" in error) || error.code !== "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") return error;
	// ws refuses the message before it knows the whole size
	const details = { size: `more than ${maxLength}`, limit: maxLength, limitName: "maxLength", direction: "incoming" };
	return createError("ERR_FRAME_TOO_LARGE", details, { cause: error });
}
