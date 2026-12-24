/**
 * Errors of a request, and what a proxy answers after them.
 */

import { createError } from "../../errors/create-error";
import type { TesturioError } from "../../errors/testurio-error";

export interface FailedRequest {
	operation: string;
	address: string;
	/** What was thrown */
	cause: unknown;
	/** The limit in ms, when it has passed */
	timeout?: number;
	/** The headers of the response had arrived */
	hasHeaders: boolean;
	/** A proxy sent the request to its backend */
	isUpstream: boolean;
}

/** Codes of Node for a certificate that is not trusted */
const NOT_TRUSTED = /SELF_SIGNED|UNABLE_TO_|^CERT_|ALTNAME_INVALID|HOSTNAME_MISMATCH/;
/** OpenSSL reads the plain text of a server as a broken TLS record */
const NO_TLS = /wrong version number|packet length too long/;

function codeOf(cause: unknown): string | undefined {
	if (typeof cause !== "object" || cause === null || !("code" in cause)) return undefined;
	return typeof cause.code === "string" ? cause.code : undefined;
}

/** "localhost" with two addresses fails with one error that has no text but holds both */
function reasonOf(cause: unknown): string {
	if (cause instanceof AggregateError && !cause.message) return cause.errors.map(reasonOf).join("; ");
	return cause instanceof Error ? cause.message : String(cause);
}

export function requestError(failure: FailedRequest): TesturioError {
	const { operation, address, cause, timeout, hasHeaders, isUpstream } = failure;
	const code = codeOf(cause);
	const place = { operation, address };
	const progress = hasHeaders ? " (headers received, body incomplete)" : undefined;

	if (isUpstream) {
		const reason = timeout === undefined ? reasonOf(cause) : `no response within ${timeout} ms${progress ?? ""}`;
		// After the headers there is no honest status any more, the connection is closed
		const status = timeout !== undefined ? 504 : hasHeaders ? undefined : 502;
		return createError("ERR_UPSTREAM", { ...place, reason, code, status }, { cause });
	}
	if (timeout !== undefined) return createError("ERR_REQUEST_TIMEOUT", { ...place, timeout, progress }, { cause });
	const isPlain = code === "EPROTO" && NO_TLS.test(reasonOf(cause));
	if (code && (isPlain || NOT_TRUSTED.test(code))) {
		const reason = `${isPlain ? "it does not speak TLS" : reasonOf(cause)} (${code})`;
		return createError("ERR_TLS_VERIFY", { ...place, reason, code }, { cause });
	}
	const reason = hasHeaders ? `the connection broke before the body was complete: ${reasonOf(cause)}` : reasonOf(cause);
	return createError("ERR_REQUEST_FAILED", { ...place, reason, code }, { cause });
}
