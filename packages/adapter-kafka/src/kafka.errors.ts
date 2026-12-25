/**
 * Kafka adapter errors.
 */

import { TimeoutError } from "testurio";
import { createError } from "testurio/internal";

export interface ConsumerJoinTimeoutDetails {
	groupId: string;
	topics: string[];
	/** Limit in milliseconds that was exceeded */
	timeout: number;
	/** The group was joined, but the consumer did not ask for messages */
	isJoined?: boolean;
}

/**
 * The consumer did not get ready in time: the limit is `groupJoinTimeoutMs` for joining its group,
 * and 2 seconds after that for the first request for messages.
 */
export class ConsumerJoinTimeoutError extends TimeoutError {
	readonly timeoutMs: number;

	constructor({ groupId, topics, timeout, isJoined }: ConsumerJoinTimeoutDetails) {
		const details = { groupId, topics, timeout };
		const text = isJoined
			? `Consumer group "${groupId}" for ${topics.join(", ")}: no fetch within ${timeout} ms after the join.`
			: createError("ERR_JOIN_TIMEOUT", details).message;
		super(text, { code: "ERR_JOIN_TIMEOUT", details });
		this.name = "ConsumerJoinTimeoutError";
		this.timeoutMs = timeout;
	}
}
