/**
 * Internal utilities for the Kafka adapter.
 */

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Generate a random lowercase alphanumeric suffix of length `n`.
 *
 * Used by `KafkaAdapter.createSubscriber` to mint per-TC consumer-group IDs
 * (`testurio-${randomSuffix(8)}`) when the user does not supply one explicitly.
 * Strength is intentionally modest — this names a transient consumer group for
 * a single test case, not a cryptographic identifier.
 */
export function randomSuffix(n: number): string {
	let out = "";
	for (let i = 0; i < n; i++) {
		out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
	}
	return out;
}

/** Runs work one after another */
export class Queue {
	private last: Promise<unknown> = Promise.resolve();

	run<T>(work: () => Promise<T>): Promise<T> {
		const result = this.last.then(work);
		this.last = result.catch(() => {});
		return result;
	}
}

/** Text of what the Kafka client threw. An error for several topics holds the reasons in `errors`. */
export function textOf(error: unknown): string {
	if (!(error instanceof Error)) return String(error);
	const [first] = "errors" in error && Array.isArray(error.errors) ? error.errors : [];
	return first instanceof Error ? first.message : error.message;
}

/** Answers of a broker that has not done the work because a new topic or group is not known everywhere yet */
const NOT_READY = new Set<unknown>([
	"UNKNOWN_TOPIC_OR_PARTITION",
	"LEADER_NOT_AVAILABLE",
	"NOT_LEADER_FOR_PARTITION",
	"GROUP_LOAD_IN_PROGRESS",
	"GROUP_COORDINATOR_NOT_AVAILABLE",
	"NOT_COORDINATOR_FOR_GROUP",
]);

/** Repeat work until the broker is ready for it. The Kafka client gives up earlier, or at once. */
export async function untilReady<T>(work: () => Promise<T>, limit = 5000): Promise<T> {
	const end = Date.now() + limit;
	for (let delay = 20; ; delay = Math.min(delay * 2, 200)) {
		try {
			return await work();
		} catch (error) {
			if (!isNotReady(error) || Date.now() + delay > end) throw error;
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
}

/** After its own attempts the client puts the answer in `cause` */
function isNotReady(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return ("type" in error && NOT_READY.has(error.type)) || isNotReady(error.cause);
}
