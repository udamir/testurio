/**
 * Redis Adapter Types
 *
 * Configuration and types for the Redis adapter.
 */

import type { RedisOptions } from "ioredis";

/**
 * Redis adapter configuration
 */
export interface RedisAdapterConfig {
	/** Redis host. Required, unless `options` has a `path` or `sentinels` */
	host?: string;

	/** Redis port (default: 6379) */
	port?: number;

	/** Redis password */
	password?: string;

	/** Database number (default: 0) */
	db?: number;

	/** Connection name for identification */
	name?: string;

	/** Enable TLS */
	tls?: boolean;

	/** Limit for the first connection in milliseconds (default: 5000) */
	connectTimeout?: number;

	/** Command timeout in milliseconds */
	commandTimeout?: number;

	/** How often a command waits for a new connection before it fails (default: 3) */
	maxRetriesPerRequest?: number;

	/** Additional ioredis options */
	options?: Partial<RedisOptions>;
}
