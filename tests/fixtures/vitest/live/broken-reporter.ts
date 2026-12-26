/** The size of the terminal cannot be read once, in the middle of the run */

import TesturioReporter from "@testurio/vitest/reporter";

export default class extends TesturioReporter {
	override onTestCaseReady(...test: Parameters<TesturioReporter["onTestCaseReady"]>): void {
		super.onTestCaseReady(...test);
		if (!test[0].name.startsWith("Pay")) return;
		Object.defineProperty(process.stdout, "columns", {
			configurable: true,
			get() {
				Object.defineProperty(process.stdout, "columns", { configurable: true, writable: true, value: 80 });
				throw new Error("no size, password=s3cret-value");
			},
		});
	}
}
