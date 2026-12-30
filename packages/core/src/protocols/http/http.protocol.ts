/**
 * HTTP Protocol
 *
 * Protocol for HTTP/REST supporting:
 * - Client requests (GET, POST, PUT, DELETE, etc.)
 * - Mock servers (real HTTP servers)
 * - Proxy servers (real HTTP proxy)
 */

import {
	checkBoolean,
	checkDuration,
	checkOptions,
	checkSchemaMap,
	type OptionCheck,
	type OptionRules,
} from "../../errors/checks";
import { createError } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import type { SyncSchemaInput } from "../../validation/validation.types";
import type {
	ClientProtocolConfig,
	InvalidPart,
	ISyncClientAdapter,
	ISyncProtocol,
	ISyncServerAdapter,
	MessageMatcher,
	ServerProtocolConfig,
} from "../base";
import { BaseSyncProtocol, DEFAULT_TIMEOUTS } from "../base";
import { HttpClientAdapter, HttpServerAdapter } from "./http.adapters";
import type {
	DefaultHttpOperations,
	HttpRequest,
	HttpRequestOptions,
	HttpResponse,
	HttpService,
	HttpServiceOfSchema,
	TransformHttpService,
} from "./http.types";
import { checkAnswer, checkRequest, requestForSchema } from "./message-checks";
import { requestForHooks } from "./query-values";
import { createRouteMatcher, type Route, routeOfSchema } from "./routes";

/**
 * HTTP protocol options
 */
export interface HttpProtocolOptions<S = never> {
	/** Typed schema for validation and type inference */
	schema?: S extends SyncSchemaInput ? S : SyncSchemaInput;
	/** Limit in ms for a request with its complete response, 0 for none. Default: 30000 */
	timeout?: number;
	/** Limit for the open connections of one client. Default: 128 */
	maxConnections?: number;
	/**
	 * A proxy sends the `Host` of its caller on, not that of `targetAddress`. For a system that compares `Host`
	 * with `Origin`, or makes absolute addresses of it. Default: false
	 */
	keepHost?: boolean;
}

const DEFAULT_MAX_CONNECTIONS = 128;

const checkConnections: OptionCheck = (owner, path, value) => {
	if (Number.isInteger(value) && Number(value) > 0) return;
	const received = describeValue(value);
	throw createError("ERR_INVALID_OPTION", { owner, path, expected: "a whole number above 0", received });
};

const OPTION_RULES: OptionRules = {
	schema: (owner, path, value) => checkSchemaMap(owner, path, value, "sync"),
	timeout: checkDuration,
	maxConnections: checkConnections,
	keepHost: checkBoolean,
};

/**
 * Resolve HTTP protocol type from generic parameter.
 *
 * Three cases:
 * 1. S = never → TransformHttpService<DefaultHttpOperations> (loose mode)
 * 2. S = SyncSchemaInput → HttpServiceOfSchema<S> (schema inference with path expansion)
 * 3. S = explicit type → TransformHttpService<S> (backward compat with path expansion)
 */
type ResolveHttpType<S> = [S] extends [never]
	? TransformHttpService<DefaultHttpOperations>
	: S extends SyncSchemaInput
		? HttpServiceOfSchema<S>
		: TransformHttpService<S>;

/**
 * HTTP Protocol
 *
 * Provides HTTP client and server functionality for testing.
 * Uses real HTTP servers and clients for actual network communication. A client returns what the server
 * sent: redirects are not followed and compressed bodies stay as they are.
 *
 * The service definition is transformed at the protocol level to:
 * - Expand path templates (e.g., `/users/{id}` → `` `/users/${string}` ``)
 * - Add typed params based on path parameters
 *
 * This keeps component types protocol-agnostic while providing type-safe paths.
 *
 * @template S - Schema input, explicit service type, or never (loose mode)
 */
export class HttpProtocol<S extends HttpService<S> = never>
	extends BaseSyncProtocol<ResolveHttpType<S>, HttpRequest, HttpResponse>
	implements ISyncProtocol<ResolveHttpType<S>, HttpRequest, HttpResponse>
{
	readonly type = "http";
	readonly needsRoute = true;
	readonly noPathHint = 'put the path into the requests and routes: { method: "GET", path: "/api/users" }.';
	/** Phantom type of the route of a server hook: a schema can hold it, a service type is not there at runtime */
	declare readonly $route: [S] extends [never] ? Route : S extends SyncSchemaInput ? Partial<Route> : Route;
	/** Phantom type of what a client sends: its query is also a text or has other values than texts */
	declare readonly $clientRequest: Omit<HttpRequest, "query"> & Pick<HttpRequestOptions, "query">;
	override readonly schema?: SyncSchemaInput;

	constructor(private options: HttpProtocolOptions<S> = {} as HttpProtocolOptions<S>) {
		super();
		checkOptions("HttpProtocol", options, OPTION_RULES);
		this.schema = options.schema as SyncSchemaInput | undefined;
	}

	/**
	 * Get protocol options
	 */
	getOptions(): HttpProtocolOptions<S> {
		return this.options;
	}

	/**
	 * Create and start HTTP server adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createServer(config: ServerProtocolConfig): Promise<ISyncServerAdapter> {
		return HttpServerAdapter.create(config);
	}

	/**
	 * Create HTTP client adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createClient(config: ClientProtocolConfig): Promise<ISyncClientAdapter> {
		const { requestTimeout } = DEFAULT_TIMEOUTS;
		const { timeout = requestTimeout, maxConnections = DEFAULT_MAX_CONNECTIONS, keepHost } = this.options;
		return HttpClientAdapter.create(config, { timeout, maxConnections, keepHost });
	}

	/**
	 * Create request matcher from options.
	 * Returns matcher function for HTTP method + path pattern matching. It writes the path parameters into
	 * the requests that it accepts.
	 *
	 * @param messageType - Operation identifier. Method and path that the options do not have are taken from
	 *   the literals of its request schema.
	 * @param payload - HTTP options with method and path
	 * @returns Matcher function, or the message type itself when there is no route
	 */
	createMessageTypeMatcher(messageType: string, payload?: Partial<HttpRequest>): MessageMatcher<HttpRequest> | string {
		const known = routeOfSchema(this.schema?.[messageType]?.request);
		const { method = known.method, path = known.path } = payload ?? {};
		if (method === undefined || path === undefined) return messageType;
		return createRouteMatcher(messageType, { method, path });
	}

	checkRequest(request: unknown): InvalidPart | undefined {
		return checkRequest(request);
	}

	checkAnswer(answer: unknown): InvalidPart | undefined {
		return checkAnswer(answer);
	}

	requestForHooks(operation: string, request: HttpRequest): unknown {
		return requestForHooks(operation, this.schema?.[operation]?.request, request);
	}

	requestForSchema(operation: string, request: unknown): unknown {
		return requestForSchema(this.schema?.[operation]?.request, request);
	}
}
