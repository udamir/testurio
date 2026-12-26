/**
 * Gives events to reporters without letting one of them harm the run or another reporter.
 */

import { createWarning, type TestWarning } from "../errors/create-error";
import { isThenable } from "../execution/handler-watch";
import { errorText } from "../execution/test-failure";
import { withLimit } from "../execution/time-limit";
import { toError } from "../utils";
import type { TestReporter } from "./reporter";

/** Longest time for one event of a reporter (ms) */
const REPORTER_LIMIT = 10_000;

type ReporterMethod = Exclude<keyof TestReporter, "name" | "needsPayloads">;
type EventArguments<M extends ReporterMethod> = Parameters<NonNullable<TestReporter[M]>>;

interface Channel {
	reporter: TestReporter;
	/** Ends when the reporter has handled its last event */
	last: Promise<void>;
	/** Events that are not handled yet */
	open: number;
	/** An event took too long: the run waits only for onComplete, in which reporters write their files */
	isSlow: boolean;
	/** onComplete took too long as well: the run waits for nothing more */
	isStuck: boolean;
	failed: Set<ReporterMethod>;
}

export class ReporterQueue {
	private readonly channels: Channel[];

	/**
	 * @param warnings - Gets one for each reporter and method that fails
	 * @param inContext - Calls a method of a reporter, given the description of that place
	 */
	constructor(
		reporters: readonly TestReporter[],
		private readonly warnings: TestWarning[],
		private readonly inContext: (place: string, call: () => unknown) => unknown = (_, call) => call(),
		private readonly limit = REPORTER_LIMIT
	) {
		this.channels = reporters.map((reporter) => ({
			reporter,
			last: Promise.resolve(),
			open: 0,
			isSlow: false,
			isStuck: false,
			failed: new Set(),
		}));
	}

	/** Every reporter gets its events one after another, the first one at once */
	send<M extends ReporterMethod>(method: M, ...args: EventArguments<M>): void {
		for (const channel of this.channels) {
			const deliver = () => this.deliver(channel, method, args);
			channel.open++;
			const handled = channel.open === 1 ? deliver() : channel.last.then(deliver);
			channel.last = handled.finally(() => channel.open--);
		}
	}

	/** Wait until all events are handled */
	async settled(): Promise<void> {
		await Promise.all(this.channels.map(({ last }) => last));
	}

	private async deliver<M extends ReporterMethod>(channel: Channel, method: M, args: EventArguments<M>): Promise<void> {
		const { reporter } = channel;
		try {
			const place = `${method}() of reporter "${reporter.name}"`;
			const answer = this.inContext(place, () => Reflect.apply(reporter[method] ?? ignore, reporter, args));
			if (!isThenable(answer)) return;
			const work = Promise.resolve(answer);
			if (channel.isStuck || (channel.isSlow && method !== "onComplete")) {
				work.catch((error) => this.warn(channel, method, error));
				return;
			}
			await withLimit(work, this.limit, () => {
				channel.isSlow = true;
				channel.isStuck = method === "onComplete";
				return new Error(`no answer within ${this.limit} ms`);
			});
		} catch (error) {
			this.warn(channel, method, error);
		}
	}

	private warn({ reporter, failed }: Channel, method: ReporterMethod, cause: unknown): void {
		if (failed.has(method)) return;
		failed.add(method);
		const reason = errorText(toError(cause)).replace(/\.$/, "");
		this.warnings.push(createWarning("WARN_REPORTER_FAILED", { reporter: reporter.name, method, reason, cause }));
	}
}

function ignore(): void {}
