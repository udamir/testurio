/** Cost of declaring assert(), which notes where it was called */

import { DataSource, TestScenario, testCase } from "testurio";
import { assertPassed, emit, noDatabase, workerArgs } from "./worker.ts";

const { count } = workerArgs<{ count: number }>();
const source = new DataSource("source", { adapter: noDatabase });

let declareUs = 0;
const passes = testCase("asserts", (test) => {
	const hook = test.use(source).exec("read", async () => 1);
	const declare = (times: number) => {
		for (let i = 0; i < times; i++) hook.assert((value) => value === 1);
	};
	declare(1000);
	const start = performance.now();
	declare(count);
	declareUs = ((performance.now() - start) * 1000) / count;
});

let formattedStacks = 0;
// V8 calls it when the text of a stack is read for the first time
Error.prepareStackTrace = (error) => {
	formattedStacks++;
	return String(error);
};
const result = await new TestScenario({ name: "asserts", components: [source] }).run(passes);
assertPassed(result);
emit({ declareUs, formattedStacks });
