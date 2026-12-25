/**
 * Time limits. No timer outlives the work that it watches.
 */

/** Longest time that a test case waits for handlers that still run when its last step has ended */
export const DRAIN_LIMIT = 1000;

/** Limit for the stop of one component unless the scenario sets another one */
export const DEFAULT_STOP_TIMEOUT = 5000;

/** Wait for `work`, but not longer than `limit` ms; 0 means no limit */
export async function withLimit<T>(work: Promise<T>, limit: number, onLimit: () => Error): Promise<T> {
	if (limit === 0) return work;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limited = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(onLimit()), limit);
	});
	try {
		return await Promise.race([work, limited]);
	} finally {
		clearTimeout(timer);
	}
}

/** The time of one part of a test case. Its signal is aborted when the time is over, or by `end()`. */
export class Deadline {
	readonly signal: AbortSignal;
	private readonly controller = new AbortController();
	private readonly aborted: Promise<never>;
	private readonly timer?: ReturnType<typeof setTimeout>;
	private readonly endsAt: number;

	/** @param limit - In ms; undefined and 0 mean no limit */
	constructor(limit: number | undefined, onLimit: () => Error, outer?: AbortSignal) {
		const { signal } = this.controller;
		this.signal = outer ? AbortSignal.any([signal, outer]) : signal;
		this.aborted = new Promise((_, reject) => {
			if (this.signal.aborted) reject(this.signal.reason);
			this.signal.addEventListener("abort", () => reject(this.signal.reason), { once: true });
		});
		this.aborted.catch(() => {});
		this.endsAt = limit ? performance.now() + limit : Number.POSITIVE_INFINITY;
		if (limit) this.timer = setTimeout(() => this.controller.abort(onLimit()), limit);
	}

	/** Milliseconds that are left */
	get remaining(): number {
		return Math.max(0, this.endsAt - performance.now());
	}

	/** Run `work` until the time is over. Work that goes on after that is ignored. */
	async race<T>(work: () => T | Promise<T>): Promise<T> {
		this.signal.throwIfAborted();
		return Promise.race([(async () => work())(), this.aborted]);
	}

	/** Lift the limit. The signal lives on. */
	release(): void {
		clearTimeout(this.timer);
	}

	end(): void {
		this.release();
		this.controller.abort();
	}
}
