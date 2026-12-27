/** Something that the live view needs fails, at the place that BROKEN tells. With SIZE the terminal tells that size */

import TesturioReporter from "@testurio/vitest/reporter";
import type { TestCase } from "vitest/node";

const { BROKEN, SIZE } = process.env;

function failOnce(object: object, name: string): void {
	const own = Object.getOwnPropertyDescriptor(object, name);
	Object.defineProperty(object, name, {
		configurable: true,
		get() {
			if (own) Object.defineProperty(object, name, own);
			throw new Error("no size, password=s3cret-value");
		},
	});
}

export default class extends TesturioReporter {
	override onInit(...vitest: Parameters<TesturioReporter["onInit"]>): void {
		if (BROKEN === "init") failOnce(process.stdout, "rows");
		super.onInit(...vitest);
	}

	override async onTestRunStart(...run: Parameters<TesturioReporter["onTestRunStart"]>): Promise<void> {
		if (BROKEN === "start") failOnce(process.stdout, "columns");
		await super.onTestRunStart(...run);
	}

	override onTestCaseReady(test: TestCase): void {
		const isLast = test.name.startsWith("Pay");
		if (BROKEN === "event") failOnce(test, "options");
		super.onTestCaseReady(test);
		if (BROKEN === "drawing" && isLast) failOnce(process.stdout, "columns");
		if (SIZE && isLast) Object.assign(process.stdout, { columns: Number(SIZE), rows: Number(SIZE) });
	}

	override async onTestRunEnd(...run: Parameters<TesturioReporter["onTestRunEnd"]>): Promise<void> {
		if (BROKEN === "end") failOnce(process.stdout, "columns");
		await super.onTestRunEnd(...run);
	}
}
