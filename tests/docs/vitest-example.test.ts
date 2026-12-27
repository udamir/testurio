/**
 * Runs the examples of the documentation that are written for Vitest: they pass, and a failed test tells the reason.
 */

import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { cleanEnv } from "../helpers/run-vitest";
import { documentationPages, modulesOf, ROOT_DIR, readPage } from "./snippets";

const PAGE = "docs-site/getting-started/installation.md";
const messages = new Map<string, string>();

interface Report {
	testResults: { name: string; message: string; assertionResults: { status: string; failureMessages: string[] }[] }[];
}

/** Runs files in a folder of their own and returns the report and the output of Vitest */
async function runFiles(files: Record<string, string>): Promise<Report & { output: string }> {
	await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
	const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-vitest-"));
	try {
		for (const [name, code] of Object.entries(files)) await writeFile(path.join(directory, name), code);
		const config = `import base from "../../vitest.config";
export default { resolve: base.resolve, test: { include: ["**/*.test.ts"], fileParallelism: false } };`;
		await writeFile(path.join(directory, "vitest.config.ts"), config);
		const report = path.join(directory, "report.json");
		const vitest = path.join(ROOT_DIR, "node_modules/vitest/vitest.mjs");
		const reporters = ["--reporter=default", "--reporter=json", `--outputFile.json=${report}`];
		const { stdout, stderr } = await promisify(execFile)(
			process.execPath,
			[vitest, "run", "--root", directory, ...reporters],
			{ cwd: directory, env: { ...cleanEnv(), NO_COLOR: "1" } }
		).catch(({ stdout, stderr }) => ({ stdout: String(stdout), stderr: String(stderr) })); // Examples may fail
		const { testResults }: Report = JSON.parse(await readFile(report, "utf8"));
		return { testResults, output: stdout + stderr };
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

beforeAll(async () => {
	const example = modulesOf(PAGE).find(({ code }) => code.includes("from 'vitest'"))?.source ?? "";
	const withPort = async (code: string, port?: number) => {
		const free = port ?? (await getFreePort());
		return code.replaceAll("port: 3000", `port: ${free}`);
	};
	const busyPort = await getFreePort();
	const other = createServer().listen(busyPort, "localhost");
	await once(other, "listening");

	try {
		const { testResults, output } = await runFiles({
			"pass.test.ts": await withPort(example),
			"check.test.ts": await withPort(example.replace("length === 1", "length === 2")),
			"start.test.ts": await withPort(example, busyPort),
			"stop.test.ts": await withPort(
				example.replace("[server, client] }", "[server, client], stop: () => { throw new Error('no cleanup'); } }")
			),
		});
		for (const { name, message, assertionResults } of testResults) {
			const failures = assertionResults.flatMap(({ failureMessages }) => failureMessages);
			messages.set(path.basename(name, ".test.ts"), [message, ...failures].join("\n"));
		}
		// The JSON of Vitest does not have the error of a describe()
		messages.set("stop", output);
	} finally {
		other.close();
	}
});

it.each([
	["pass", /^\n*$/],
	["check", /The predicate returned false\.[\s\S]*step 3\/3 onResponse\("getUsers"\)/],
	["start", /Server "mock" could not start[\s\S]*EADDRINUSE/],
	["stop", /FAIL {2}stop\.test\.ts > User API\n[\s\S]*no cleanup/],
])("T-PKG-12: the Vitest example shows the reason: %s", (name, text) => {
	expect(messages.get(name)).toMatch(text);
});

const PORT = /\bport: (\d+)/g;

it.each([
	PAGE,
	"docs-site/getting-started/quick-start.md",
	"docs-site/guide/test-runner.md",
	"docs-site/api/vitest.md",
	"docs-site/examples/http.md",
	"docs-site/migration/0.10.md",
	"packages/vitest/README.md",
])("T-PKG-12: the examples for Vitest of %s pass", async (page) => {
	const ports = new Map<string, number>();
	const files: Record<string, string> = {};
	let count = 0;
	for (const { name, code, source } of modulesOf(page)) {
		if (/from ['"]\.\/generated/.test(code)) continue;
		const isTest = /from ['"]vitest['"]/.test(code);
		for (const [, printed] of source.matchAll(PORT)) {
			if (!ports.has(printed)) ports.set(printed, await getFreePort());
		}
		files[`${name}${isTest ? ".test" : ""}.ts`] = source.replaceAll(PORT, (_, port) => `port: ${ports.get(port)}`);
		if (isTest) count++;
	}

	const { testResults, output } = await runFiles(files);
	expect(testResults, output).toHaveLength(count);
	const statuses = testResults.flatMap(({ assertionResults }) => assertionResults.map(({ status }) => status));
	expect(new Set(statuses.filter((status) => status !== "skipped")), output).toEqual(new Set(["passed"]));
	expect(output).not.toContain("Failed Suites");
});

it("T-PKG-12: every page uses the same check of the result", () => {
	const checks = documentationPages().flatMap((page) => readPage(page).match(/expect\(result\.passed.*/g) ?? []);
	expect(checks.length).toBeGreaterThan(0);
	expect(new Set(checks)).toEqual(
		new Set(["expect(result.passed, result.testCases[0]?.error ?? result.error).toBe(true);"])
	);
});
