/**
 * Time limits. No timer outlives the work that it watches.
 */

import { url as inspectorUrl } from "node:inspector";
import { isObject } from "../errors/checks";

/** Longest time that a test case waits for handlers that still run when its last step has ended */
export const DRAIN_LIMIT = 1000;

/** The same after a cancel, for handlers that end because of it. The others are left */
export const CANCEL_LIMIT = 50;

/** Limit for the stop of one component unless the scenario sets another one */
export const DEFAULT_STOP_TIMEOUT = 5000;

/** On `process`, because both formats of the package may be loaded at once */
const HAS_TOLD = Symbol.for("testurio.timeLimitsAreOff");

/**
 * A time limit that a stopped debugger must not reach: undefined, for no limit, while one is attached.
 * Not for limits of cleaning up. 0 keeps its meaning, which is not the same everywhere.
 */
export function patience<T extends number | undefined>(limit: T): T | undefined {
	if (!limit || !inspectorUrl()) return limit;
	if (!Reflect.has(process, HAS_TOLD)) {
		Reflect.set(process, HAS_TOLD, true);
		process.stderr.write("A debugger is attached: time limits are off.\n");
	}
	return undefined;
}

/** The time that is left for one part of the cleanup, or of a start, after a cancel (ms); Infinity: no limit */
export function limitAfterCancel(timeout: number | undefined, stopTimeout: number): number {
	return Math.min(timeout || Number.POSITIVE_INFINITY, stopTimeout || Number.POSITIVE_INFINITY);
}

/** Wait for `work`, but not longer than `limit` ms; undefined and 0 mean no limit */
export async function withLimit<T>(work: Promise<T>, limit: number | undefined, onLimit: () => Error): Promise<T> {
	if (!limit) return work;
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
	private timer?: ReturnType<typeof setTimeout>;
	private endsAt = Number.POSITIVE_INFINITY;

	/** @param limit - In ms; undefined and 0 mean no limit */
	constructor(limit: number | undefined, onLimit: () => Error, outer?: AbortSignal) {
		const { signal } = this.controller;
		this.signal = outer ? AbortSignal.any([signal, outer]) : signal;
		this.aborted = new Promise((_, reject) => {
			if (this.signal.aborted) reject(this.signal.reason);
			this.signal.addEventListener("abort", () => reject(this.signal.reason), { once: true });
		});
		this.aborted.catch(() => {});
		if (limit) this.shorten(limit, onLimit);
	}

	/** End in `limit` ms, unless it ends earlier anyway */
	shorten(limit: number, onLimit: () => Error): void {
		if (limit >= this.remaining) return;
		clearTimeout(this.timer);
		this.endsAt = performance.now() + limit;
		this.timer = setTimeout(() => this.controller.abort(onLimit()), limit);
	}

	/** End `limit` ms after `cancel`, unless it ends earlier anyway */
	shortenAfter(cancel: AbortSignal, limit: number, onLimit: () => Error): void {
		if (limit === Number.POSITIVE_INFINITY) return;
		const shorten = () => this.shorten(limit, onLimit);
		if (cancel.aborted) shorten();
		else cancel.addEventListener("abort", shorten, { once: true, signal: this.signal });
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

/** What a library throws when a signal has ended its work. Others have an error of their own, nobody can know them all */
export function isEndedBy({ aborted, reason }: AbortSignal, error: unknown): boolean {
	if (!aborted) return false;
	for (let at = error, depth = 0; isObject(at) && depth < 5; at = at.cause, depth++)
		if (at === reason || at.name === "AbortError") return true;
	return error === reason;
}
