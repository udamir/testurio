/**
 * Runs the Vitest example of the documentation with Vitest: a failed test must tell the reason.
 */

import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { documentationPages, modulesOf, ROOT_DIR, readPage } from "./snippets";

const PAGE = "docs-site/getting-started/installation.md";
const messages = new Map<string, string>();

interface Report {
	testResults: { name: string; message: string; assertionResults: { failureMessages: string[] }[] }[];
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

	await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
	const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-vitest-"));
	try {
		const files = {
			pass: await withPort(example),
			check: await withPort(example.replace("length === 1", "length === 2")),
			start: await withPort(example, busyPort),
			stop: await withPort(
				example.replace("const result", "scenario.stop(() => { throw new Error('no cleanup'); });\nconst result")
			),
		};
		for (const [name, code] of Object.entries(files)) await writeFile(path.join(directory, `${name}.test.ts`), code);
		const config = `import base from "../../vitest.config";
export default { resolve: base.resolve, test: { include: ["**/*.test.ts"] } };`;
		await writeFile(path.join(directory, "vitest.config.ts"), config);

		const report = path.join(directory, "report.json");
		const vitest = path.join(ROOT_DIR, "node_modules/vitest/vitest.mjs");
		const args = [vitest, "run", "--root", directory, "--reporter=json", `--outputFile=${report}`];
		// Vitest ends with an error, because examples fail
		await promisify(execFile)(process.execPath, args, { cwd: directory }).catch(() => {});
		const { testResults }: Report = JSON.parse(await readFile(report, "utf8"));
		for (const { name, message, assertionResults } of testResults) {
			const failures = assertionResults.flatMap(({ failureMessages }) => failureMessages);
			messages.set(path.basename(name, ".test.ts"), [message, ...failures].join("\n"));
		}
	} finally {
		other.close();
		await rm(directory, { recursive: true, force: true });
	}
});

it.each([
	["pass", /^\n*$/],
	["check", /The predicate returned false\.[\s\S]*step 3\/3 onResponse\("getUsers"\)/],
	["start", /Server "mock" could not start[\s\S]*EADDRINUSE/],
	["stop", /no cleanup/],
])("T-PKG-12: the Vitest example shows the reason: %s", (name, text) => {
	expect(messages.get(name)).toMatch(text);
});

it("T-PKG-12: every page uses the same check of the result", () => {
	const checks = documentationPages().flatMap((page) => readPage(page).match(/expect\(result\.passed.*/g) ?? []);
	expect(checks.length).toBeGreaterThan(0);
	expect(new Set(checks)).toEqual(
		new Set(["expect(result.passed, result.testCases[0]?.error ?? result.error).toBe(true);"])
	);
});
