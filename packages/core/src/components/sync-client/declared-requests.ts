/**
 * The requests that a test case has declared so far, to find the one that a response step is about.
 */

import type { Component, ITestCaseContext } from "../base/base.types";
import type { Step } from "../base/step.types";
import { stepOperation } from "../base/wait-message";

interface DeclaredRequest {
	step: Step;
	hasResponse: boolean;
}

/** use() makes a new builder with every call, but the test case is the same */
const declared = new WeakMap<ITestCaseContext, DeclaredRequest[]>();

function traceIdOf({ params }: Step): unknown {
	return Object(params).traceId;
}

export class DeclaredRequests {
	private readonly all: DeclaredRequest[];

	constructor(
		context: ITestCaseContext,
		private readonly component: Component
	) {
		this.all = declared.get(context) ?? [];
		declared.set(context, this.all);
	}

	add(step: Step): void {
		this.all.push({ step, hasResponse: false });
	}

	/** A response step was declared for this request */
	answer(step: Step): void {
		const request = this.all.find((entry) => entry.step === step);
		if (request) request.hasResponse = true;
	}

	/**
	 * With a trace id the request that has the same one. Without it the oldest request of the operation
	 * that has no response step yet, or the latest when all have one.
	 */
	find(operation: string, traceId?: string): Step | undefined {
		const same = this.all.filter(
			({ step }) =>
				step.component === this.component &&
				stepOperation(step) === operation &&
				(traceId === undefined || traceIdOf(step) === traceId)
		);
		return (same.find(({ hasResponse }) => !hasResponse) ?? same.at(-1))?.step;
	}

	/** For messages */
	describe(): string[] {
		return this.all
			.filter(({ step }) => step.component === this.component)
			.map(({ step }) => {
				const traceId = traceIdOf(step);
				return `request("${stepOperation(step)}")${traceId === undefined ? "" : ` with trace id "${traceId}"`}`;
			});
	}
}
