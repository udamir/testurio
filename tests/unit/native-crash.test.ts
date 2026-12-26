/**
 * The helper that repeats a run of Vitest after a crash in machine code.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { repeatAfterCrash, runNode } from "../helpers/run-vitest";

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

it("runNode() ends a process that never ends by itself", async () => {
	await expect(runNode(["-e", "setInterval(() => {}, 1000)"], {}, { limit: 500 })).rejects.toThrow(
		"did not end within 500 ms"
	);
});
