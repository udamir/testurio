/**
 * ClickHouse Adapter
 *
 * DataSource adapter for ClickHouse using the official `@clickhouse/client`
 * (HTTP transport). Wraps the raw client in a `ClickHouseClientWrapper` for
 * ergonomic seed/assert flows; raw client access is available via
 * `getClickHouseClient()` and `wrapper.raw()`.
 */

import { setImmediate } from "node:timers/promises";
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { DataSourceAdapter, DataSourceAdapterEvents, Unsubscribe } from "testurio";
import {
	checkAdapterOptions,
	checkBoolean,
	checkCount,
	checkDuration,
	checkHost,
	checkObject,
	checkPort,
	checkText,
	connectionError,
	createError,
	patience,
	withLimit,
} from "testurio/internal";
import type { ClickHouseAdapterConfig } from "./clickhouse.types.js";
import { ClickHouseClientWrapper } from "./clickhouse.wrapper.js";

const OPTIONS = {
	url: checkText,
	host: checkHost,
	port: checkPort,
	tls: checkBoolean,
	username: checkText,
	password: checkText,
	database: checkText,
	requestTimeout: checkDuration,
	maxOpenConnections: checkCount,
	compression: checkObject,
	application: checkText,
	clickhouseSettings: checkObject,
};

const URL_OPTION = {
	name: "url",
	pattern: /^https?:\/\//i,
	example: "http://localhost:8123",
	alternatives: ["host", "port", "database"],
};

/** Limit for the first answer of the server (ms), unless the user has set requestTimeout */
const CONNECT_LIMIT = 5000;

/**
 * ClickHouse Adapter Implementation
 *
 * @example
 * ```typescript
 * const adapter = new ClickHouseAdapter({
 *   url: "http://localhost:8123",
 *   database: "testdb",
 * });
 *
 * const ds = new DataSource("clickhouse", { adapter });
 * await ds.start();
 *
 * await ds.exec(async (db) => {
 *   const rows = await db.query<{ c: string }>({
 *     query: "SELECT count() AS c FROM events",
 *   });
 *   return Number(rows[0].c);
 * });
 * ```
 */
export class ClickHouseAdapter implements DataSourceAdapter<ClickHouseClientWrapper, ClickHouseAdapterConfig> {
	readonly type = "clickhouse";
	readonly config: ClickHouseAdapterConfig;

	private client: ClickHouseClient | null = null;
	private wrapper: ClickHouseClientWrapper | null = null;
	private connected = false;
	private closing?: Promise<void>;
	private closed = new AbortController();
	private eventHandlers: Map<keyof DataSourceAdapterEvents, Set<(data: unknown) => void>> = new Map();

	constructor(config: ClickHouseAdapterConfig) {
		checkAdapterOptions("ClickHouseAdapter", config, OPTIONS, URL_OPTION);
		this.config = config;
	}

	/**
	 * Build ClickHouse HTTP URL from config.
	 */
	private buildUrl(): string {
		if (this.config.url) {
			return this.config.url;
		}
		const scheme = this.config.tls ? "https" : "http";
		const host = this.config.host ?? "localhost";
		const port = this.config.port ?? 8123;
		return `${scheme}://${host}:${port}`;
	}

	private createClient(): ClickHouseClient {
		const { config } = this;
		return createClient({
			url: this.buildUrl(),
			username: config.username ?? "default",
			password: config.password ?? "",
			database: config.database,
			request_timeout: config.requestTimeout,
			max_open_connections: config.maxOpenConnections ?? 10,
			compression: {
				request: config.compression?.request ?? false,
				response: config.compression?.response ?? true,
			},
			application: config.application,
			clickhouse_settings: config.clickhouseSettings,
			...config.options,
		});
	}

	/**
	 * Initialize the adapter and verify address, user and database with a first query.
	 */
	async init(): Promise<void> {
		const { config } = this;
		let client: ClickHouseClient | undefined;
		try {
			if (this.client) throw new Error("ClickHouseAdapter is already initialized");
			client = this.createClient();
			this.client = client;
			await verify(client, config.requestTimeout ?? CONNECT_LIMIT);
			if (this.client !== client) throw new Error("the adapter was disposed during its start");
			this.closed = new AbortController();
			this.wrapper = new ClickHouseClientWrapper(client, this.closed.signal);
		} catch (cause) {
			if (client && this.client === client) this.client = null;
			await client?.close().catch(() => {});
			const url = URL.parse(String(config.options?.url ?? this.buildUrl()));
			const error = connectionError({ address: url?.host, cause, config });
			this.emit("error", error);
			throw error;
		}
		this.connected = true;
		this.emit("connected", undefined);
	}

	/**
	 * Dispose of the adapter and close the connection. Queries that still run fail.
	 */
	async dispose(): Promise<void> {
		const { client } = this;
		if (!client) return this.closing;

		this.client = null;
		this.wrapper = null;
		this.connected = false;
		this.closed.abort();
		// The HTTP agent still connects for the requests that were waiting; close what it opens now
		this.closing = setImmediate()
			.then(() => client.close())
			.catch(() => {});
		await this.closing;
		this.emit("disconnected", undefined);
	}

	/**
	 * Get the wrapper exposed to `DataSource.exec` callbacks.
	 */
	getClient(): ClickHouseClientWrapper {
		if (!this.wrapper || !this.connected) throw notConnected("getClient");
		return this.wrapper;
	}

	/**
	 * Escape hatch: access the underlying `@clickhouse/client` instance.
	 */
	getClickHouseClient(): ClickHouseClient {
		if (!this.client || !this.connected) throw notConnected("getClickHouseClient");
		return this.client;
	}

	isConnected(): boolean {
		return this.connected;
	}

	on<K extends keyof DataSourceAdapterEvents>(
		event: K,
		handler: (data: DataSourceAdapterEvents[K]) => void
	): Unsubscribe {
		if (!this.eventHandlers.has(event)) {
			this.eventHandlers.set(event, new Set());
		}
		this.eventHandlers.get(event)?.add(handler as (data: unknown) => void);
		return () => {
			this.eventHandlers.get(event)?.delete(handler as (data: unknown) => void);
		};
	}

	private emit<K extends keyof DataSourceAdapterEvents>(event: K, data: DataSourceAdapterEvents[K]): void {
		const handlers = this.eventHandlers.get(event);
		if (handlers) {
			for (const handler of handlers) {
				handler(data);
			}
		}
	}
}

function notConnected(method: string): Error {
	return createError("ERR_NOT_STARTED", { componentType: "ClickHouseAdapter", state: "not connected", method });
}

/** ping() of the client checks neither the database nor, in its default form, the user */
async function verify(client: ClickHouseClient, limit: number): Promise<void> {
	const work = client.query({ query: "SELECT 1" }).then((result) => result.text());
	await withLimit(work, patience(limit), () => new Error(`no answer within ${limit} ms`));
}

/**
 * Factory function to create a ClickHouse adapter.
 */
export function createClickHouseAdapter(config: ClickHouseAdapterConfig): ClickHouseAdapter {
	return new ClickHouseAdapter(config);
}
