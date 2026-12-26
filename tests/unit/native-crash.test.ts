/**
 * The helper that repeats a run of Vitest after a crash in machine code.
 */

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cleanEnv, repeatAfterCrash, runNode, TEMP } from "../helpers/run-vitest";

const CRASH = "Tests 1 passed\nmemory allocation of 48 bytes failed\n";

describe("repeatAfterCrash()", () => {
	afterEach(() => vi.restoreAllMocks());

	it.each([
		[["fine"]],
		[[CRASH, "fine"]],
		[[CRASH, CRASH, "fine"]],
	])("returns the first run without a crash: %#", async (outputs) => {
		const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const left = [...outputs];
		const result = await repeatAfterCrash(() => ({ output: left.shift() ?? "", extra: 1 }));

		expect(result).toEqual({ output: "fine", extra: 1 });
		expect(left).toEqual([]);
		expect(write).toHaveBeenCalledTimes(outputs.length - 1);
		for (const [text] of write.mock.calls) expect(text).toContain("memory allocation of 48 bytes failed");
	});

	it("knows the crash of two threads that mix their lines", async () => {
		vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const left = ["memory allocation of memory allocation of 48 bytes failed\n", "fine"];
		const result = await repeatAfterCrash(() => ({ output: left.shift() ?? "" }));
		expect(result.output).toBe("fine");
	});

	it("gives up after two repeats, with the output", async () => {
		vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const run = vi.fn(() => ({ output: CRASH }));
		await expect(repeatAfterCrash(run)).rejects.toThrow(`Vitest crashed 3 times:\n${CRASH}`);
		expect(run).toHaveBeenCalledTimes(3);
	});
});

/** It ignores the wish to end, and prints its number */
const STUBBORN = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("pid", process.pid);';

const isAlive = (pid: number) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};

it("runNode() ends a process that never ends by itself", async () => {
	const error: unknown = await runNode(["-e", STUBBORN], {}, { limit: 1000 }).catch((reason: unknown) => reason);
	expect(String(error)).toContain("did not end within 1000 ms");
	const [, pid] = /pid (\d+)/.exec(String(error)) ?? [];
	expect(Number(pid)).toBeGreaterThan(0);
	expect(isAlive(Number(pid))).toBe(false);
});

it.runIf(process.platform !== "win32").each<NodeJS.Signals | "exit">(["SIGTERM", "exit"])(
	"a process of runNode() does not stay when the tests end: %s",
	async (end) => {
		const helper = JSON.stringify(new URL("../helpers/run-vitest.ts", import.meta.url).href);
		// The child tells its number to the parent of its parent
		const start = `import { runNode } from ${helper}; import { existsSync } from "node:fs";
			void runNode(["-e", ${JSON.stringify(`${STUBBORN} require("node:fs").writeFileSync(process.env.STARTED, String(process.pid));`)}], { STARTED: process.env.STARTED });
			while (!existsSync(process.env.STARTED)) await new Promise((resolve) => setTimeout(resolve, 20));
			${end === "exit" ? "process.exit(3);" : 'process.kill(process.pid, "SIGTERM");'}`;
		mkdirSync(TEMP, { recursive: true });
		const file = path.join(TEMP, `started-${randomUUID()}`);
		onTestFinished(() => rmSync(file, { force: true }));
		const parent = spawnSync(process.execPath, ["--input-type=module", "-e", start], {
			env: { ...cleanEnv(), STARTED: file },
			encoding: "utf8",
		});
		expect([parent.status, parent.signal], parent.stderr).toEqual(end === "exit" ? [3, null] : [null, "SIGTERM"]);
		await expect.poll(() => isAlive(Number(readFileSync(file, "utf8")))).toBe(false);
	}
);
