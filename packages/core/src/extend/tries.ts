/** Runs an action, more than once when it has retry(), and checks the form of what it gives. The check changes nothing */

import { copyOf } from "../components/base/payload-validation";
import { runWithRetry } from "../components/base/retry";
import type { RetryPolicy } from "../components/base/retry.types";
import type { Step } from "../components/base/step.types";
import type { ResultAttachment } from "../execution/execution.types";
import type { SchemaLike } from "../validation";

export interface TryParts {
	run: (files: ResultAttachment[]) => unknown;
	schema?: SchemaLike;
	/** The error for a value of another form */
	misfit: (value: unknown, cause: unknown) => unknown;
	/** Aborted when the step fails or its test case ends */
	signal: AbortSignal;
}

export class Tries {
	/** Of the last try. It is no error of the try, so retry() does not begin again */
	misfit: unknown;

	constructor(
		private readonly step: Step,
		private readonly parts: TryParts
	) {}

	/** @param again - Whether there is another try */
	async all(again: RetryPolicy<unknown> | undefined, name: string, signal: AbortSignal): Promise<unknown> {
		const value = await (again ? runWithRetry(again, () => this.one(), name, { signal }) : this.one());
		if (this.misfit) throw this.misfit;
		return value;
	}

	private async one(): Promise<unknown> {
		const { run, schema, signal } = this.parts;
		const files: ResultAttachment[] = [];
		this.step.attachments ??= files;
		try {
			const value = await run(files);
			if (!schema) return value;
			try {
				await schema.parse(copyOf(value));
				return value;
			} catch (cause) {
				this.misfit = this.parts.misfit(value, cause);
				return undefined;
			}
		} finally {
			// A retry begins anew. One that the time limit has cut off does not take away the files of the last one
			if (!signal.aborted) this.step.attachments = files;
		}
	}
}
