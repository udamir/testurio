/**
 * What an editor does with files of this folder: it reads their tests from the source text, and runs each by its
 * name or its line. Prints JSON.
 */

import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TestCase, TestModule, TestSuite } from "vitest/node";
import { createVitest } from "./package-vitest.mts";

const [output, how, ...files] = process.argv.slice(2);
const vitest = await createVitest(
	"test",
	{
		config: path.join(import.meta.dirname, "vitest.config.ts"),
		watch: false,
		reporters: [{}],
		includeTaskLocation: how !== "no-location",
	},
	{ logLevel: "error" }
);

const entry = (task: TestCase | TestSuite) => ({
	type: task.type,
	name: task.fullName,
	mode: task.options.mode,
	line: task.location?.line,
	column: task.location?.column,
});
/** The modules of a run are those of all runs before too, with Vitest 5.1.0 also an older one of the same file */
const childrenOf = (modules: readonly TestModule[], file: string) =>
	modules.findLast(({ relativeModuleId }) => relativeModuleId === file)?.children;
const treeOf = (modules: readonly TestModule[], file: string) => {
	const children = childrenOf(modules, file);
	return children ? [...children.allSuites(), ...children.allTests()].map(entry) : [];
};
const ranOf = (modules: readonly TestModule[], file: string) =>
	[...(childrenOf(modules, file)?.allTests() ?? [])]
		.filter((test) => test.result().state !== "skipped")
		.map((test) => ({ name: test.fullName, state: test.result().state }));

const results = [];
for (const file of files) {
	const specifications = await vitest.globTestSpecifications([file]);
	const source = treeOf(await vitest.parseSpecifications(specifications), file);
	const run = treeOf((await vitest.runTestSpecifications(specifications)).testModules, file);
	const clicks = [];
	for (const { type, name, line, mode } of how === "clicks" ? run : []) {
		if (mode === "skip") continue;
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		vitest.setGlobalTestNamePattern(new RegExp(type === "test" ? `^${escaped}$` : `^${escaped}`));
		const byName = ranOf((await vitest.runTestSpecifications(specifications)).testModules, file);
		vitest.resetGlobalTestNamePattern();
		const byLine = [];
		for (const { project, moduleId } of type === "test" ? specifications : []) {
			const one = project.createSpecification(moduleId, { testLines: line ? [line] : [] });
			byLine.push(...ranOf((await vitest.runTestSpecifications([one])).testModules, file));
		}
		clicks.push({ type, name, byName, byLine });
	}
	results.push({ file, source, run, clicks });
}
const errors = vitest.state.getUnhandledErrors().map(String);
writeFileSync(output, JSON.stringify({ results, errors }));
await vitest.close();
appendFileSync(output, "\n");
