/**
 * Sending on what has arrived. Hooks see parsed messages; what they did not change goes on as it came,
 * byte for byte.
 */

import { isDeepStrictEqual } from "node:util";
import { encodeBody, parseBody } from "./body";
import {
	changeHeaders,
	endToEnd,
	forwardedHeaders,
	getHeader,
	toHeaderList,
	toHeaderRecord,
	withoutHeaders,
} from "./headers";
import type { HttpHeaders, HttpRequest, HttpRequestOptions, HttpResponse } from "./http.types";
import { queryText, queryValues } from "./query";
import { withOriginalTexts } from "./query-values";
import { hasOwnType } from "./web-body";
import type { BodyBytes, EncodedRequest, EncodedResponse, FullRequest, FullResponse, HeaderList } from "./wire.types";

/** A message as it arrived */
interface Original<W> {
	wire: W;
	/** The body without its compression; the same bytes when there is none, or when it cannot be removed */
	plain?: Uint8Array;
}

/** What hooks can change */
interface Content {
	headers?: HttpHeaders;
	body?: unknown;
}

const requests = new WeakMap<object, Original<FullRequest>>();
const responses = new WeakMap<object, Original<FullResponse>>();

export function parseRequest({ wire, plain }: Original<FullRequest>): HttpRequest {
	const [path, query] = splitTarget(wire.target);
	return {
		method: wire.method,
		path,
		query: queryValues(query),
		...parseContent(wire.headers, { body: wire.body, plain }),
	};
}

export function parseResponse({ wire, plain }: Original<FullResponse>): HttpResponse {
	return { code: wire.status, ...parseContent(wire.headers, { body: wire.body, plain, defaultType: "text/plain" }) };
}

function parseContent(
	headers: HeaderList,
	{ body, plain, defaultType }: { body?: Uint8Array; plain?: Uint8Array; defaultType?: string }
): Pick<HttpRequest, "headers" | "body"> {
	const contentType = getHeader(headers, "content-type") ?? defaultType;
	const contentEncoding = plain ? undefined : getHeader(headers, "content-encoding");
	return { headers: toHeaderRecord(headers), body: parseBody(plain ?? body, { contentType, contentEncoding }) };
}

function splitTarget(target: string): [path: string, query: string] {
	const start = target.indexOf("?");
	return start < 0 ? [target, ""] : [target.slice(0, start), target.slice(start + 1)];
}

export function targetOf({ path, query }: Pick<HttpRequestOptions, "path" | "query">): string {
	const text = queryText(query);
	return text ? `${path}${path.includes("?") ? "&" : "?"}${text}` : path;
}

/** Parse a request and keep its original, for a proxy that sends it on */
export function receiveRequest(original: Original<FullRequest>): HttpRequest {
	const request = parseRequest(original);
	requests.set(request, original);
	return request;
}

/** Parse the response of a backend and keep its original */
export function receiveResponse(original: Original<FullResponse>): HttpResponse {
	const response = parseResponse(original);
	responses.set(response, original);
	return response;
}

interface EncodedContent {
	headers: HeaderList;
	body?: BodyBytes;
}

/** Encode a new body. Its length is written by the one who sends it. */
function withBody(headers: HeaderList, body: unknown): EncodedContent {
	const list = withoutHeaders(headers, ["content-length", "transfer-encoding"]);
	const given = getHeader(list, "content-type");
	const { bytes, contentType } = encodeBody(body, given);
	const isMissing = given === undefined && contentType !== undefined;
	return { headers: isMissing ? [...list, ["Content-Type", contentType]] : list, body: bytes };
}

/** The headers and bytes of a message of the user */
export function encodeContent({ headers, body }: Content): EncodedContent {
	return withBody(toHeaderList(headers), body);
}

/** A changed message. An unchanged body keeps its bytes, a new one is sent without compression. */
function changeContent(
	original: { headers: HeaderList; body?: Uint8Array },
	before: Content,
	after: Content
): EncodedContent {
	const headers = changeHeaders(original.headers, before.headers ?? {}, after.headers);
	if (isDeepStrictEqual(before.body, after.body)) return { headers, body: original.body };
	const isSame = (name: string) => after.headers?.[name] === before.headers?.[name];
	// What the hook left as it was describes the old body
	const old = ["content-encoding", ...(hasOwnType(after.body) ? ["content-type"] : [])].filter(isSame);
	return withBody(withoutHeaders(headers, old), after.body);
}

/**
 * The request that a proxy sends to its backend.
 *
 * @param received - The request as `receiveRequest()` gave it
 * @param request - What the hooks made of it, or the same object
 * @param keepHost - Option of the protocol
 */
export function requestToForward(
	received: HttpRequest,
	request: HttpRequestOptions,
	keepHost?: boolean
): EncodedRequest | undefined {
	const original = requests.get(received);
	if (!original) return undefined;
	const before = parseRequest(original);
	const { wire } = original;
	const [, text] = splitTarget(wire.target);
	const { path, query: sent = {} } = request;
	const query = typeof sent === "string" ? sent : withOriginalTexts(received, sent, before.query ?? {});
	const isSameQuery = query === text || isDeepStrictEqual(query, before.query);
	return {
		method: request.method,
		// Written again, the same values can be other bytes
		target: isSameQuery && path === before.path ? wire.target : targetOf({ path, query: isSameQuery ? text : query }),
		...changeContent({ headers: forwardedHeaders(wire.headers, keepHost), body: wire.body }, before, request),
	};
}

/**
 * The answer that a proxy returns, or undefined when no backend gave it.
 *
 * @param received - The response as `receiveResponse()` gave it
 * @param response - What the hooks made of it, or the same object
 */
export function responseToReturn(received: HttpResponse, response: HttpResponse): EncodedResponse | undefined {
	const original = responses.get(received);
	if (!original) return undefined;
	const before = parseResponse(original);
	const { wire } = original;
	return {
		status: response.code,
		reason: response.code === wire.status ? wire.reason : undefined,
		...changeContent({ headers: endToEnd(wire.headers), body: wire.body }, before, response),
	};
}
