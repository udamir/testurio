/**
 * Redis Adapter
 *
 * DataSource adapter for Redis using ioredis.
 * Provides connection lifecycle management and native client access.
 */

import type Redis from "ioredis";
import type { DataSourceAdapter, DataSourceAdapterEvents, Unsubscribe } from "testurio";
import { checkOptions, createError } from "testurio/internal";
import {
	CONNECTION_RULES,
	checkDriverOptions,
	checkServerAddress,
	closeClient,
	connectClient,
	connectionFailure,
	connectionOptions,
	createClient,
	isClosing,
	startError,
	withoutSecrets,
} from "../connection";
import type { RedisAdapterConfig } from "./redis.types";

/**
 * Redis Adapter Implementation
 *
 * Wraps ioredis client with DataSourceAdapter interface.
 * Handles connection lifecycle, events, and reconnection.
 *
 * @example
 * ```typescript
 * const adapter = new RedisAdapter({
 *   host: "localhost",
 *   port: 6379,
 *   password: "secret",
 * });
 *
 * const ds = new DataSource("cache", { adapter });
 * await ds.start();
 *
 * await ds.exec(async (client) => {
 *   await client.set("key", "value");
 *   return client.get("key");
 * });
 * ```
 */
export class RedisAdapter implements DataSourceAdapter<Redis, RedisAdapterConfig> {
	readonly type = "redis";
	readonly config: RedisAdapterConfig;

	private client: Redis | null = null;
	private closing?: Promise<void>;
	private connected = false;
	private eventHandlers = new Map<keyof DataSourceAdapterEvents, Set<(data: unknown) => void>>();

	constructor(config: RedisAdapterConfig) {
		checkServerAddress("RedisAdapter", config, config?.options);
		checkOptions("RedisAdapter", config, { ...CONNECTION_RULES, options: checkDriverOptions });
		this.config = config;
	}

	/**
	 * Initialize the adapter and connect to Redis. It fails after `connectTimeout`, and leaves nothing open then.
	 */
	async init(): Promise<void> {
		const options = connectionOptions(this.config, this.config.options);
		if (this.client) throw startError(options, new Error("RedisAdapter is already initialized"));

		const client = createClient(options);
		this.client = client;
		client.on("ready", () => this.setConnected(true));
		client.on("close", () => this.setConnected(false));
		client.on("error", (error: Error) => {
			if (!isClosing(client)) this.emit("error", withoutSecrets(client, error));
		});
		try {
			await connectClient(client);
		} catch (cause) {
			if (this.client === client) this.client = null;
			throw startError(options, cause);
		}
	}

	/**
	 * Dispose of the adapter and disconnect from Redis, also while it still connects
	 */
	async dispose(): Promise<void> {
		if (this.client) {
			this.closing = closeClient(this.client);
			this.client = null;
			this.setConnected(false);
		}
		await this.closing;
	}

	private setConnected(connected: boolean): void {
		if (this.connected === connected) return;
		this.connected = connected;
		this.emit(connected ? "connected" : "disconnected", undefined);
	}

	/**
	 * Get the native ioredis client
	 */
	getClient(): Redis {
		if (!this.client) {
			throw createError("ERR_NOT_STARTED", {
				componentType: "RedisAdapter",
				state: "not connected",
				method: "getClient",
			});
		}
		if (!this.connected) throw new Error(connectionFailure(this.client));
		return this.client;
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

/**
 * Factory function to create a Redis adapter
 */
export function createRedisAdapter(config: RedisAdapterConfig): RedisAdapter {
	return new RedisAdapter(config);
}
