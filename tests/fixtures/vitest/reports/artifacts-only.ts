/** Not a reporter of testurio: it records what the tests have sent all the same */

import type { Reporter, TestCase } from "vitest/node";
import { record } from "../lib";

export default class implements Reporter {
	onTestCaseResult(test: TestCase): void {
		if (test.result().state === "skipped") return;
		const artifacts = test.artifacts().map(({ type }) => type);
		record(`artifacts ${JSON.stringify({ test: test.fullName, artifacts })}`);
	}
}
