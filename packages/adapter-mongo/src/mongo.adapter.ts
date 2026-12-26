/**
 * MongoDB Adapter
 *
 * DataSource adapter for MongoDB using the official MongoDB driver.
 * Provides connection management and native client access.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { Socket } from "node:net";
import { type Db, MongoClient, type MongoClientOptions } from "mongodb";
import type { DataSourceAdapter, DataSourceAdapterEvents, Unsubscribe } from "testurio";
import {
	checkAdapterOptions,
	checkBoolean,
	checkCount,
	checkDuration,
	checkHost,
	checkPort,
	checkText,
	connectionError,
	createError,
	invalidOption,
	patience,
	withLimit,
} from "testurio/internal";
import type { MongoAdapterConfig } from "./mongo.types.js";

const OPTIONS = {
	uri: checkText,
	host: checkHost,
	port: checkPort,
	database: checkText,
	username: checkText,
	password: checkText,
	authSource: checkText,
	replicaSet: checkText,
	maxPoolSize: checkCount,
	minPoolSize: checkCount,
	connectTimeoutMS: checkDuration,
	socketTimeoutMS: checkDuration,
	serverSelectionTimeoutMS: checkDuration,
	heartbeatFrequencyMS: checkDuration,
	tls: checkBoolean,
	appName: checkText,
};

const URL_OPTION = {
	name: "uri",
	pattern: /^mongodb(?:\+srv)?:\/\//i,
	example: "mongodb://localhost:27017",
	alternatives: ["host", "port", "database"],
};

/** They give way to values in the URI */
const DEFAULTS = {
	maxPoolSize: 10,
	minPoolSize: 0,
	connectTimeoutMS: 30000,
	serverSelectionTimeoutMS: 5000,
	heartbeatFrequencyMS: 10000,
} satisfies MongoClientOptions;

interface Connection {
	client: MongoClient;
	sockets: SocketLog;
}

/** How long operations that still run may delay dispose() (ms) */
const CLOSE_LIMIT = 500;

/**
 * MongoDB Adapter Implementation
 *
 * Wraps MongoDB client with DataSourceAdapter interface.
 * Handles connection lifecycle, events, and reconnection.
 *
 * @example
 * ```typescript
 * const adapter = new MongoAdapter({
 *   uri: "mongodb://localhost:27017",
 *   database: "testdb",
 * });
 *
 * const ds = new DataSource("mongodb", { adapter });
 * await ds.start();
 *
 * await ds.exec(async (db) => {
 *   const users = await db.collection("users").find().toArray();
 *   return users;
 * });
 * ```
 */
export class MongoAdapter implements DataSourceAdapter<Db, MongoAdapterConfig> {
	readonly type = "mongodb";
	readonly config: MongoAdapterConfig;

	private connection: Connection | null = null;
	private db: Db | null = null;
	private connected = false;
	private closing?: Promise<void>;
	private eventHandlers: Map<keyof DataSourceAdapterEvents, Set<(data: unknown) => void>> = new Map();

	constructor(config: MongoAdapterConfig) {
		checkAdapterOptions("MongoAdapter", config, OPTIONS, URL_OPTION);
		if (config.password !== undefined && config.username === undefined) {
			throw invalidOption("MongoAdapter", "username", "a text, because password is given", undefined);
		}
		this.config = config;
	}

	/**
	 * Build MongoDB connection URI from config
	 */
	private buildUri(): string {
		if (this.config.uri) {
			return this.config.uri;
		}

		const { host = "localhost", port = 27017, database = "" } = this.config;
		return `mongodb://${host}:${port}/${encodeURIComponent(database)}`;
	}

	private createClient(): MongoClient {
		const { config } = this;
		const uri = this.buildUri();
		const inUri = new Set([...new URLSearchParams(uri.split("?")[1]).keys()].map((name) => name.toLowerCase()));
		const defaults = Object.entries(DEFAULTS).filter(([name]) => !inUri.has(name.toLowerCase()));
		const { maxPoolSize, minPoolSize, connectTimeoutMS, socketTimeoutMS, serverSelectionTimeoutMS } = config;
		const { heartbeatFrequencyMS, tls, appName, username, password, authSource, replicaSet } = config;
		const own: MongoClientOptions = {
			maxPoolSize,
			minPoolSize,
			connectTimeoutMS,
			socketTimeoutMS,
			serverSelectionTimeoutMS,
			heartbeatFrequencyMS,
			tls,
			appName,
			auth: username === undefined ? undefined : { username, password },
			authSource,
			replicaSet,
		};
		const given = Object.entries(own).filter(([, value]) => value !== undefined);
		return new MongoClient(uri, { ...Object.fromEntries([...defaults, ...given]), ...config.options });
	}

	/**
	 * Initialize the adapter and connect to MongoDB
	 */
	async init(): Promise<void> {
		const { config } = this;
		let connection: Connection | undefined;
		try {
			if (this.connection) throw new Error("MongoAdapter is already initialized");
			const client = this.createClient();
			connection = { client, sockets: new SocketLog(client) };
			this.connection = connection;
			connection.client.on("error", (error: Error) => {
				this.emit("error", error);
			});
			const db = await connect(connection, config.database);
			if (this.connection !== connection) throw new Error("the adapter was disposed during its start");
			this.db = db;
		} catch (cause) {
			if (connection && this.connection === connection) this.connection = null;
			if (connection) await close(connection);
			throw connectionError({ address: connection && addressOf(connection.client), cause, config });
		}
		this.connected = true;
		this.emit("connected", undefined);
	}

	/**
	 * Dispose of the adapter and close the connection. Operations that still run fail.
	 */
	async dispose(): Promise<void> {
		const { connection } = this;
		if (!connection) return this.closing;

		this.connection = null;
		this.db = null;
		this.connected = false;
		this.closing = close(connection);
		await this.closing;
		this.emit("disconnected", undefined);
	}

	/**
	 * Get the native MongoDB Db instance
	 */
	getClient(): Db {
		if (!this.db || !this.connected) throw notConnected("getClient");
		return this.db;
	}

	/**
	 * Get the underlying MongoClient instance
	 * Useful for operations that need direct client access
	 */
	getMongoClient(): MongoClient {
		if (!this.connection || !this.connected) throw notConnected("getMongoClient");
		return this.connection.client;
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

function notConnected(method: string): Error {
	return createError("ERR_NOT_STARTED", { componentType: "MongoAdapter", state: "not connected", method });
}

/**
 * Notes the sockets that the driver opens. It gives no access to them, and does not close one that waits for
 * the first answer of a server that says nothing.
 */
class SocketLog {
	private readonly scope = new AsyncLocalStorage<true>();
	private readonly sockets = new Set<Socket>();
	private isConnecting = false;

	constructor(client: MongoClient) {
		subscribe("net.client.socket", this.note);
		// A connection for a query of the user. The driver opens its socket directly after this event.
		client.on("connectionCreated", () => {
			this.isConnecting = true;
			queueMicrotask(() => {
				this.isConnecting = false;
			});
		});
	}

	/** Notes what the work opens, and the monitoring that it starts */
	run<T>(work: () => T): T {
		return this.scope.run(true, work);
	}

	destroy(): void {
		unsubscribe("net.client.socket", this.note);
		for (const socket of this.sockets) socket.destroy();
	}

	private readonly note = (message: unknown): void => {
		const socket: unknown = Reflect.get(Object(message), "socket");
		if (!(this.isConnecting || this.scope.getStore()) || !(socket instanceof Socket)) return;
		this.sockets.add(socket);
		socket.once("close", () => this.sockets.delete(socket));
	};
}

/** The driver limits only the search for a server, not the first commands to it */
async function connect({ client, sockets }: Connection, database: string | undefined): Promise<Db> {
	// Without a name the driver takes the database of the URI
	const db = client.db(database);
	const work = sockets.run(() => client.connect()).then(() => db.command({ ping: 1 }));
	const limit = client.options.serverSelectionTimeoutMS;
	// The error of the driver itself says more
	await withLimit(work, patience(limit && limit + 500), () => new Error(`no answer within ${limit} ms`));
	return db;
}

/** Never rejects, and takes no longer than the limit, also when the server does not answer */
async function close({ client, sockets }: Connection): Promise<void> {
	// The driver forgets its topology only when the server has answered to the end of the sessions
	const topology: unknown = Reflect.get(client, "topology");
	const work = sockets.run(() => client.close());
	await withLimit(work, CLOSE_LIMIT, () => new Error("still in use")).catch(() => {});
	for (const method of ["closeCheckedOutConnections", "close"]) {
		const run: unknown = topology instanceof Object && Reflect.get(topology, method);
		if (typeof run === "function") run.call(topology);
	}
	sockets.destroy();
}

function addressOf({ options }: MongoClient): string {
	return options.srvHost ?? options.hosts.join(", ");
}

/**
 * Factory function to create a MongoDB adapter
 */
export function createMongoAdapter(config: MongoAdapterConfig): MongoAdapter {
	return new MongoAdapter(config);
}
