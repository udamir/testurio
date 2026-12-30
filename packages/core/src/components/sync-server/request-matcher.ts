/**
 * Which messages a hook of a server takes.
 */

import type { ErrorDetails } from "../../errors/render";
import { TesturioError } from "../../errors/testurio-error";
import type { ISyncProtocol, MessageMatcher } from "../../protocols/base";
import { type HookMatcher, typedMatcher } from "../base/hook-index";
import type { Step } from "../base/step.types";

/** A request, or the response of the backend in a proxy */
export interface ServerMessage {
	/** The same as `operation` for a request; responses have types of their own */
	type: string;
	/** As the adapter named the request: GET /users/7, or the method of gRPC */
	operation: string;
	/** What the handlers get */
	payload: unknown;
	/** What matchers look at, also for a response */
	request: unknown;
}

const responseType = (operation: string) => `response to ${operation}`;

export function requestMessage(operation: string, request: unknown): ServerMessage {
	return { type: operation, operation, payload: request, request };
}

export function responseMessage(operation: string, request: unknown, response: unknown): ServerMessage {
	return { type: responseType(operation), operation, payload: response, request };
}

export interface ServerHookParams {
	messageType: string;
	/** Method and path for HTTP */
	options?: object;
	/** Further condition of the user */
	matcher?: (request: unknown) => boolean;
	/** Only of a wait step */
	strictOrder?: boolean;
}

/** The matcher of the protocol; a text where the protocol tells the operation of a request */
export function routeOf(
	protocol: ISyncProtocol,
	{ messageType, options }: ServerHookParams,
	place: ErrorDetails = {}
): string | (MessageMatcher<unknown> & Pick<HookMatcher, "messageTypes" | "typePrefix">) {
	try {
		return protocol.createMessageTypeMatcher?.(messageType, options) ?? messageType;
	} catch (error) {
		throw error instanceof TesturioError ? error.withPlace(place) : error;
	}
}

export function createRequestMatcher(protocol: ISyncProtocol, step: Step): HookMatcher {
	const params = step.params as ServerHookParams;
	const route = routeOf(protocol, params);
	const wantsResponse = step.type === "onResponse";

	const isMatch = (message: unknown): boolean => {
		const { type, operation, request } = message as ServerMessage;
		if ((type !== operation) !== wantsResponse) return false;
		if (typeof route === "string" ? route !== operation : !route(operation, request)) return false;
		if (!params.matcher) return true;
		return params.matcher(protocol.requestForHooks?.(params.messageType, request) ?? request);
	};
	const types = typeof route === "string" ? [route] : route.messageTypes;
	if (types) return typedMatcher(wantsResponse ? types.map(responseType) : types, isMatch);
	const prefix = typeof route === "string" ? undefined : route.typePrefix;
	if (prefix === undefined) return isMatch;
	return Object.assign(isMatch, { typePrefix: wantsResponse ? responseType(prefix) : prefix });
}
