/**
 * One run after another, for a reporter. In watch mode Vitest tells the start of a run also while the one before still
 * gets ready or goes on.
 */

import { setTimeout as delay } from "node:timers/promises";
import type { Vitest } from "vitest/node";

/** Vitest, also between the reporters and the first file */
type Runner = Pick<Vitest, "waitForTestRunEnd">;

/** A run whose reporters are ready has begun after this time, or never begins (ms) */
const BEGIN_LIMIT = 5000;

export class RunOrder {
	/** Waits for the run that was started last */
	private untilOver: () => Promise<void> = async () => {};
	/** Of the run that goes on */
	private tellEnd = () => {};

	constructor(private readonly beginLimit = BEGIN_LIMIT) {}

	/** Prepares a run when the one before is over. For `onTestRunStart()`: Vitest waits for it */
	start(vitest: Runner, prepare: () => Promise<void>): Promise<void> {
		const { promise: end, resolve } = Promise.withResolvers<void>();
		const ready = this.untilOver().then(() => {
			this.tellEnd = resolve;
			return prepare();
		});
		this.untilOver = async () => {
			const isReady = await ready.then(
				() => true,
				() => false
			);
			if (isReady) await Promise.race([end, this.withoutEnd(vitest)]);
		};
		return ready;
	}

	/** For `onTestRunEnd()`, also when it fails */
	end(): void {
		this.tellEnd();
	}

	/** Vitest does not tell the end when another reporter has thrown an error at the start or at the end */
	private async withoutEnd(vitest: Runner): Promise<void> {
		// Its errors belong to Vitest
		const idle = () => vitest.waitForTestRunEnd().catch(() => {});
		await idle();
		await delay(this.beginLimit, undefined, { ref: false });
		await idle();
	}
}
