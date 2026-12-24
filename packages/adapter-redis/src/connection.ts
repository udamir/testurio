/**
 * Connections to Redis from the first attempt to the end.
 */

import Redis, { type RedisOptions } from "ioredis";
import {
	checkBoolean,
	checkDuration,
	checkPort,
	createError,
	invalidOption,
	isObject,
	type OptionCheck,
	type OptionRules,
	redactText,
} from "testurio/internal";

/** Limit for the first connection (ms) */
const CONNECT_LIMIT = 5000;
/** How long a server may take to answer QUIT (ms) */
const CLOSE_LIMIT = 500;
/** How long a server may take to close the connection after that (ms) */
const DESTROY_LIMIT = 100;

/** Options that all adapters have in common */
export interface ConnectionConfig {
	host?: string;
	port?: number;
	password?: string;
	db?: number;
	name?: string;
	tls?: boolean;
	connectTimeout?: number;
	commandTimeout?: number;
	maxRetriesPerRequest?: number;
}

interface ConnectionState {
	closing?: Promise<void>;
	/** Why there is no connection at the moment */
	lastError?: Error;
}

const states = new WeakMap<Redis, ConnectionState>();

function stateOf(client: Redis): ConnectionState {
	const state = states.get(client) ?? {};
	states.set(client, state);
	return state;
}

// ─── Options ───

const checkText: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string") throw invalidOption(owner, path, "a text", value);
};

const checkHost: OptionCheck = (owner, path, value) => {
	if (typeof value === "string" && value.trim() && !value.includes("/")) return;
	throw invalidOption(owner, path, "a host name or IP address without protocol", value, ADDRESS_HINT);
};

export const checkCount: OptionCheck = (owner, path, value) => {
	if (Number.isSafeInteger(value) && Number(value) >= 0) return;
	throw invalidOption(owner, path, "a whole number from 0", value);
};

export const checkDriverOptions: OptionCheck = (owner, path, value) => {
	if (!isObject(value)) throw invalidOption(owner, path, "an object", value);
};

const ADDRESS_HINT = 'write { host: "localhost", port: 6379 }.';

export const CONNECTION_RULES: OptionRules = {
	host: checkHost,
	port: checkPort,
	password: checkText,
	db: checkCount,
	name: checkText,
	tls: checkBoolean,
	connectTimeout: checkDuration,
	commandTimeout: checkDuration,
	maxRetriesPerRequest: checkCount,
};

/** The address has to be given, in the options of the adapter or in those of ioredis */
export function checkServerAddress(owner: string, config: unknown, driverOptions: unknown): void {
	const given = { ...(isObject(driverOptions) && driverOptions), ...(isObject(config) && config) };
	if ("url" in given) {
		// It may hold a password
		const received = `a value of the type ${typeof given.url}`;
		const expected = "nothing, because host and port are the address";
		throw createError("ERR_INVALID_OPTION", { owner, path: "url", expected, received, hint: ADDRESS_HINT });
	}
	if ([given.host, given.path, given.sentinels].every((value) => value === undefined)) {
		throw invalidOption(owner, "host", "a host name or IP address", undefined, ADDRESS_HINT);
	}
}

export function connectionOptions(config: ConnectionConfig, driverOptions: RedisOptions = {}): RedisOptions {
	return {
		host: config.host,
		port: config.port ?? 6379,
		password: config.password,
		db: config.db ?? 0,
		name: config.name,
		tls: config.tls ? {} : undefined,
		connectTimeout: config.connectTimeout ?? CONNECT_LIMIT,
		commandTimeout: config.commandTimeout,
		maxRetriesPerRequest: config.maxRetriesPerRequest ?? 3,
		disconnectTimeout: DESTROY_LIMIT,
		...driverOptions,
	};
}

// ─── Start and end ───

/** A client that does not connect yet. It connects again by itself only after it was connected once. */
export function createClient(options: RedisOptions): Redis {
	const { retryStrategy = (attempt: number) => Math.min(attempt * 50, 2000) } = options;
	let wasReady = false;
	const client = new Redis({
		...options,
		lazyConnect: true,
		retryStrategy: (attempt) => (wasReady ? retryStrategy(attempt) : null),
	});
	// Every publisher listens to it
	client.setMaxListeners(0);
	client.on("ready", () => {
		wasReady = true;
		stateOf(client).lastError = undefined;
	});
	// Without a listener ioredis prints errors to the console
	client.on("error", (error: Error) => {
		stateOf(client).lastError = withoutSecrets(client, error);
	});
	return client;
}

/** Wait until the client can be used. When that fails, nothing of it is left. */
export async function connectClient(client: Redis): Promise<void> {
	let first: Error | undefined;
	const noteError = (error: Error) => {
		first ??= error;
	};
	client.on("error", noteError);
	const limit = client.options.connectTimeout ?? CONNECT_LIMIT;
	try {
		const isInTime = await within(client.connect(), limit);
		if (!isInTime) throw first ?? new Error(`no answer within ${limit} ms`);
		// ioredis goes on with database 0 when the server refuses the one of the options
		if (first?.name === "ReplyError") throw first;
	} catch (error) {
		const isDisposed = isClosing(client);
		await closeClient(client);
		if (isDisposed) throw new Error("the adapter was disposed during its start");
		// Without an error of the socket ioredis only says "Connection is closed."
		const isCut = reasonOf(error) === "Connection is closed.";
		throw withoutSecrets(client, first ?? (isCut ? new Error("the server closed the connection") : error));
	} finally {
		client.off("error", noteError);
	}
}

/** Whether testurio ends this client. What happens to its connection then is no loss. */
export function isClosing(client: Redis): boolean {
	return stateOf(client).closing !== undefined;
}

/** End the client in whatever state it is. Every call waits for the same end, and none of them rejects. */
export function closeClient(client: Redis): Promise<void> {
	const state = stateOf(client);
	state.closing ??= endClient(client);
	return state.closing;
}

async function endClient(client: Redis): Promise<void> {
	const isEnded = () => client.status === "end";
	if (isEnded()) return;
	const ended = new Promise<void>((resolve) => client.once("end", () => resolve()));
	if (client.status === "ready") await within(client.quit(), CLOSE_LIMIT).catch(() => {});
	if (isEnded()) return;

	// Between two attempts there is no connection whose end could be awaited
	const isBetweenAttempts = client.status === "reconnecting";
	client.disconnect();
	if (!isBetweenAttempts) await within(ended, CLOSE_LIMIT);
}

/** Wait for `work`, but not longer than `limit` ms; 0 means no limit. Tells whether it was in time. */
async function within(work: Promise<unknown>, limit: number): Promise<boolean> {
	if (limit === 0) return work.then(() => true);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<boolean>((resolve) => {
		timer = setTimeout(() => resolve(false), limit);
	});
	try {
		return await Promise.race([work.then(() => true), late]);
	} finally {
		clearTimeout(timer);
	}
}

// ─── Errors ───

export function addressOf({ path, sentinels, host, port }: RedisOptions): string {
	if (path) return path;
	const servers = sentinels?.length ? sentinels : [{ host, port }];
	return servers.map((server) => `${server.host}:${server.port}`).join(", ");
}

/** An adapter that cannot start. The scenario adds the component. */
export function startError(options: RedisOptions, cause: unknown) {
	return createError("ERR_COMPONENT_START", { address: addressOf(options), reason: reasonOf(cause) }, { cause });
}

/** Why a command failed. Without a connection ioredis only tells how often it has tried. */
export function commandFailure(client: Redis, cause: unknown): string {
	const { lastError } = stateOf(client);
	if (client.status === "ready" || !lastError) return reasonOf(cause);
	return `no connection to ${addressOf(client.options)}: ${reasonOf(lastError)}`;
}

/** Why there is no connection at the moment */
export function connectionFailure(client: Redis): string {
	const { lastError } = stateOf(client);
	return `the connection to ${addressOf(client.options)} was lost${lastError ? `: ${reasonOf(lastError)}` : ""}`;
}

/** Node leaves the message empty when a host has more than one address */
function reasonOf(error: unknown): string {
	if (error instanceof AggregateError && !error.message) return error.errors.map(reasonOf).join("; ");
	return error instanceof Error ? error.message : String(error);
}

/** The same error without the password. ioredis keeps the arguments of the failed AUTH command in it. */
export function withoutSecrets<T>(client: Redis, error: T): T {
	if (!(error instanceof Error)) return error;
	const { password, sentinelPassword } = client.options;
	const secrets = [password, sentinelPassword].filter((secret) => typeof secret === "string");
	for (const name of ["message", "stack"] as const) {
		const text = error[name];
		if (!text) continue;
		const value = redactText(text, secrets);
		if (value !== text) Object.defineProperty(error, name, { value, configurable: true, writable: true });
	}
	const { command } = error as { command?: { name?: string; args?: unknown[] } };
	if (command?.name === "auth" || command?.name === "hello") command.args = [];
	return error;
}
