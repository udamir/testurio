/**
 * PostgreSQL Adapter
 *
 * DataSource adapter for PostgreSQL using node-postgres (pg).
 * Provides connection pool management and native client access.
 */

import { Socket } from "node:net";
import { Client, Pool, type PoolConfig } from "pg";
import type { Address, DataSourceAdapter, DataSourceAdapterEvents, Unsubscribe } from "testurio";
import {
	checkAdapterOptions,
	checkBooleanOrObject,
	checkCount,
	checkDuration,
	checkHost,
	checkPort,
	checkText,
	connectionError,
	createError,
	withLimit,
} from "testurio/internal";
import type { PostgresAdapterConfig } from "./pg.types.js";

const OPTIONS = {
	host: checkHost,
	port: checkPort,
	database: checkText,
	user: checkText,
	password: checkText,
	connectionString: checkText,
	max: checkCount,
	min: checkCount,
	connectionTimeoutMillis: checkDuration,
	idleTimeoutMillis: checkDuration,
	ssl: checkBooleanOrObject,
	statementTimeout: checkDuration,
	queryTimeout: checkDuration,
	applicationName: checkText,
};

const URL_OPTION = {
	name: "connectionString",
	/** Also the path of a Unix socket */
	pattern: /^(?:postgres(?:ql)?:\/\/|socket:|\/)/i,
	example: "postgres://user:password@localhost:5432/db",
	alternatives: ["host", "port", "database"],
};

/** How long a running query may delay dispose() (ms) */
const CLOSE_LIMIT = 500;

/** A pool with everything that keeps the process alive */
interface Connection {
	pool: Pool;
	clients: Set<Client>;
	sockets: Set<Socket>;
}

/**
 * PostgreSQL Adapter Implementation
 *
 * Wraps node-postgres Pool with DataSourceAdapter interface.
 * Handles connection pooling, lifecycle, and events.
 *
 * @example
 * ```typescript
 * const adapter = new PostgresAdapter({
 *   host: "localhost",
 *   port: 5432,
 *   database: "mydb",
 *   user: "postgres",
 *   password: "secret",
 * });
 *
 * const ds = new DataSource("db", { adapter });
 * await ds.start();
 *
 * await ds.exec(async (pool) => {
 *   const result = await pool.query("SELECT * FROM users");
 *   return result.rows;
 * });
 * ```
 */
export class PostgresAdapter implements DataSourceAdapter<Pool, PostgresAdapterConfig> {
	readonly type = "postgres";
	readonly config: PostgresAdapterConfig;

	private connection: Connection | null = null;
	private connected = false;
	private closing?: Promise<void>;
	private eventHandlers: Map<keyof DataSourceAdapterEvents, Set<(data: unknown) => void>> = new Map();

	constructor(config: PostgresAdapterConfig) {
		checkAdapterOptions("PostgresAdapter", config, OPTIONS, URL_OPTION);
		this.config = config;
	}

	/**
	 * Initialize the adapter and create the connection pool
	 */
	async init(): Promise<void> {
		const { config } = this;
		const poolConfig: PoolConfig = {
			host: config.host ?? "localhost",
			port: config.port ?? 5432,
			database: config.database,
			user: config.user,
			password: config.password,
			connectionString: config.connectionString,
			max: config.max ?? 10,
			min: config.min ?? 0,
			connectionTimeoutMillis: config.connectionTimeoutMillis ?? 5000,
			idleTimeoutMillis: config.idleTimeoutMillis ?? 10000,
			statement_timeout: config.statementTimeout,
			query_timeout: config.queryTimeout,
			application_name: config.applicationName,
			ssl: config.ssl,
			...config.options,
		};
		const address = addressOf(poolConfig);
		if (this.connection) {
			throw connectionError({ address, cause: undefined, config, reason: "PostgresAdapter is already initialized" });
		}

		const connection = this.createPool(poolConfig);
		this.connection = connection;
		try {
			// Verify connection by acquiring and releasing a client
			const client = await connection.pool.connect();
			client.release();
			if (this.connection !== connection) throw new Error("the adapter was disposed during its start");
		} catch (cause) {
			if (this.connection === connection) this.connection = null;
			await close(connection);
			throw connectionError({ address, cause, config });
		}
		this.connected = true;
		this.emit("connected", undefined);
	}

	private createPool(config: PoolConfig): Connection {
		const clients = new Set<Client>();
		const sockets = new Set<Socket>();
		const pool = new Pool({
			// pg does not give access to its sockets
			stream: () => {
				const socket = new Socket();
				sockets.add(socket);
				return socket.once("close", () => sockets.delete(socket));
			},
			...config,
		});
		pool.on("connect", (client) => {
			if (client instanceof Client) clients.add(client);
		});
		pool.on("remove", (client) => {
			if (client instanceof Client) clients.delete(client);
		});
		pool.on("error", (error: Error) => {
			this.emit("error", error);
		});
		return { pool, clients, sockets };
	}

	/**
	 * Dispose of the adapter and close all connections. Queries that still run after 500 ms fail.
	 */
	async dispose(): Promise<void> {
		const { connection } = this;
		if (!connection) return this.closing;

		this.connection = null;
		this.connected = false;
		this.closing = close(connection);
		await this.closing;
		this.emit("disconnected", undefined);
	}

	/**
	 * Get the native pg Pool
	 */
	getClient(): Pool {
		if (!this.connection || !this.connected) {
			throw createError("ERR_NOT_STARTED", {
				componentType: "PostgresAdapter",
				state: "not connected",
				method: "getClient",
			});
		}
		return this.connection.pool;
	}

	/**
	 * Check if adapter is connected
	 */
	isConnected(): boolean {
		return this.connected;
	}

	/**
	 * Subscribe to adapter events
	 */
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

	/**
	 * Emit an event to all subscribers
	 */
	private emit<K extends keyof DataSourceAdapterEvents>(event: K, data: DataSourceAdapterEvents[K]): void {
		const handlers = this.eventHandlers.get(event);
		if (handlers) {
			for (const handler of handlers) {
				handler(data);
			}
		}
	}
}

/** Never rejects, and takes no longer than the limit, also when the server does not answer */
async function close({ pool, clients, sockets }: Connection): Promise<void> {
	const allClosed = [...sockets].map((socket) => new Promise((resolve) => socket.once("close", resolve)));
	const work = Promise.all([pool.end(), ...allClosed]).then(() => {});
	await withLimit(work, CLOSE_LIMIT, () => new Error("still in use")).catch(() => {});
	// A client whose socket is destroyed before it ends reports that as an error that nobody listens to
	for (const client of clients) client.end().catch(() => {});
	for (const socket of sockets) socket.destroy();
}

function addressOf({ connectionString, host, port }: PoolConfig): Address | undefined {
	if (!connectionString) return { host: host ?? "localhost", port: port ?? 5432 };
	const url = URL.parse(connectionString);
	return url?.hostname ? { host: url.hostname, port: Number(url.port) || 5432 } : undefined;
}

/**
 * Factory function to create a PostgreSQL adapter
 */
export function createPostgresAdapter(config: PostgresAdapterConfig): PostgresAdapter {
	return new PostgresAdapter(config);
}
