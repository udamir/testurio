/**
 * Runs the examples of the documentation as they are printed. Only their ports are replaced by free
 * ones, because other programs of the machine may use them.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { TestCase, TestScenario } from "testurio";
import { expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { modulesOf, ROOT_DIR } from "./snippets";

const PAGES = [
	"README.md",
	"docs-site/getting-started/introduction.md",
	"docs-site/getting-started/quick-start.md",
	"docs-site/getting-started/core-concepts.md",
	"docs-site/guide/matching-and-waiting.md",
	"docs-site/guide/proxy-mode.md",
	"docs-site/examples/http.md",
	"docs-site/examples/proxy.md",
	"docs-site/examples/websocket.md",
	"docs-site/examples/tcp.md",
	"packages/protocol-tcp/README.md",
	"packages/protocol-ws/README.md",
];

it.each(PAGES)("T-PKG-07: the examples of %s pass without a warning", async (page) => {
	const ports = new Map<string, number>();
	const usePort = async (printed: string) => {
		if (printed !== "0" && !ports.has(printed)) ports.set(printed, await getFreePort());
	};
	const modules = modulesOf(page).filter(({ code }) => !/from ['"]vitest['"]/.test(code));
	for (const { source } of modules) {
		for (const [, printed] of source.matchAll(PORT)) await usePort(printed);
	}

	await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
	const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-examples-"));
	try {
		for (const { name, source } of modules) {
			const code = source.replaceAll(PORT, (text, printed) => `port: ${ports.get(printed) ?? text.slice(6)}`);
			await writeFile(path.join(directory, `${name}.ts`), code);
		}
		expect(await runModules(directory, modules)).toBeGreaterThan(0);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

const PORT = /\bport: (\d+)/g;

interface Example {
	name: string;
	line: number;
	hidden: boolean;
}

/** Returns the number of test cases that ran */
async function runModules(directory: string, modules: Example[]): Promise<number> {
	const print = console.log;
	const done = new Set<unknown>();
	let scenario: TestScenario | undefined;
	console.log = () => {};
	try {
		for (const { name, line, hidden } of modules) {
			const values = Object.values<unknown>(await import(path.join(directory, `${name}.ts`)));
			if (hidden) continue;
			scenario = values.findLast((value) => value instanceof TestScenario) ?? scenario;

			// A block that runs its test case itself keeps the result
			const results = values.filter(isResult);
			const testCases = values.filter((value) => value instanceof TestCase && !done.has(value));
			for (const testCase of testCases) done.add(testCase);
			if (results.length === 0 && testCases.length > 0) {
				if (!scenario) throw new Error(`Line ${line} has a test case, but no scenario before it`);
				results.push(await scenario.run(testCases.filter((value) => value instanceof TestCase)));
			}
			for (const { error, passed, warnings } of results) {
				expect({ line, passed, error, warnings }).toEqual({ line, passed: true, error: undefined, warnings: [] });
			}
		}
	} finally {
		console.log = print;
	}
	return done.size;
}

function isResult(value: unknown): value is Awaited<ReturnType<TestScenario["run"]>> {
	return typeof value === "object" && value !== null && "testCases" in value && "passed" in value;
}
