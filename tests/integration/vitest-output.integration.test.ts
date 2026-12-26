/**
 * The lines of the reporter of testurio without a terminal, as in CI.
 */

import { describe, expect, it } from "vitest";
import { lineOf, runVitest } from "../helpers/run-vitest";

const FILE = "reports/output.test.ts";
const reporter = "@testurio/vitest/reporter";
const ESC = "\u001b";

/** Everything between the first line of Vitest and its summary of the errors, with times as 1ms and "/" in paths */
function linesOf(output: string): string {
	const [, lines = ""] = output.split(/^ RUN .*$/m);
	return lines
		.split(/^⎯+ Failed Tests/m)[0]
		.replace(/\b\d+ms\b/g, "1ms")
		.replaceAll(/\b(reports|live)\\/g, "$1/")
		.trim();
}

describe("Output", { timeout: 60_000 }, () => {
	it("T-52: lines, steps of a failed test, warnings and the summary", async () => {
		const { output, exitCode } = await runVitest([FILE, "--retry=1"], { reporter });
		// Only the summary has the whole text, once for equal errors
		const place = `${FILE}:${lineOf(FILE, ".toBe(label)")}:55`;
		const error = `Assertion failed

  Expected: toBe "two"
  Received: "one"
  At: test case "Log in", step 3/3 onResponse("work"), Client "users client", ${place}`;

		expect(output.replaceAll("reports\\", "reports/").split(error)).toHaveLength(2);
		expect(exitCode).toBe(1);
		expect(linesOf(output)).toContain("stdout | reports/output.test.ts > Users > Prints\na line of the test");
		// Vitest writes the output of a test at any time before its result
		expect(linesOf(output).replace(/^stdout \|.*\n.*\n\n/m, "")).toBe(
			`
 ✓ ${FILE} > Users > Passes 1ms
 ✓ ${FILE} > Users > Second try 1ms (retry x1)
 ✓ ${FILE} > Users > Prints 1ms
 ✓ ${FILE} > Users > Warns 1ms

   ❯ ${FILE}:${lineOf(FILE, 'test("Warns"')}:2 warning
     ↳ Server "users server": onRequest("work") was never called.
         Arrived instead: "POST /work" (1)

 × ${FILE} > Users > Checkout > Log in 1ms (retry x1)
   → Assertion failed: expected "two", received "one"
   → Assertion failed: expected "two", received "one"
     ✓ 1 Request work
     ✓ 2 Handle request work
     ✗ 3 Handle response for work
 ↓ ${FILE} > Users > Checkout > Pay 1ms ["Log in" failed]
 ↓ ${FILE} > Users > Not ready
 ✓ ${FILE} > plain 1ms`.trim()
		);
		expect(output).toMatch(
			/ Test Files {2}1 failed \(1\)\n {6}Tests {2}1 failed \| 5 passed \| 2 skipped \(8\)\n.*\n.*\n\n {3}Warnings {2}1\n/
		);
		expect(output).not.toContain("\u001b");
	});

	it("T-129: the first line of each error below its test, all of them in the summary", async () => {
		const { output } = await runVitest(["reports/error-texts"], { reporter });
		expect(
			linesOf(output)
				.split("\n")
				.filter((line) => line.startsWith(" "))
				.map((line) => line.replace(/ +$/, ""))
		).toEqual([
			"   → first",
			" × reports/error-texts.test.ts > empty lines 1ms",
			"   → first",
			" × reports/error-texts.test.ts > colours 1ms",
			"   → first",
			" × reports/error-texts.test.ts > colours in one line 1ms",
			"   → \u001b[1mfirst\u001b[22m",
			" × reports/error-texts.test.ts > no text 1ms",
			"   →",
			" × reports/error-texts.test.ts > no error 1ms",
			"   → undefined",
		]);
		expect(output.split("⎯ Failed Tests")[1].match(/second/g)?.length).toBeGreaterThanOrEqual(3);
	});

	it("T-52: `verbose` shows all steps and one line for each payload", async () => {
		const { output } = await runVitest([FILE, "-t", "Passes"], {
			reporter: "./reports/reporter.ts",
			env: { VERBOSE: "1" },
		});
		const lines = linesOf(output);
		expect(lines.split("\n").slice(0, 3).join("\n")).toBe(
			`✓ ${FILE} > Users > Passes 1ms
     ✓ 1 Request work
         request {"method":"POST","path":"/work","body":{"label":"one"}}`
		);
		expect(lines).toContain(
			'         response {"code":200,"body":{"label":"one"}}\n     ✓ 3 Handle response for work\n'
		);
	});

	it("T-53: errors and warnings of Vitest for GitHub Actions", async () => {
		const { output } = await runVitest([FILE, "--reporter=github-actions"], {
			reporter,
			env: { GITHUB_ACTIONS: "true" },
		});
		const command = (type: string, line: string) =>
			new RegExp(`^::${type} file=.*output\\.test\\.ts,(?:title=.*,)?line=${lineOf(FILE, line)},column=\\d+::`, "m");
		expect(output).toMatch(command("warning", 'test("Warns"'));
		expect(output).toMatch(command("error", ".toBe(label)"));
	});

	describe("T-118: without a terminal", () => {
		const NOTE = "The live view needs a terminal.";
		/** Codes that move the cursor, erase or hide it */
		const MOVES = new RegExp(`${ESC}\\[\\??\\d*[A-HJKhl]`);

		it.each<[string, string, Record<string, string>, number]>([
			["the default", reporter, {}, 0],
			["CI=1", reporter, { CI: "1" }, 0],
			["plain", "./live/plain-reporter.ts", {}, 0],
			["live", "./live/live-reporter.ts", {}, 1],
		])("%s: only lines that stay", async (_, name, env, notes) => {
			const { output, exitCode } = await runVitest(["live/slow"], { reporter: name, env: { PAUSE: "300", ...env } });
			expect(exitCode).toBe(0);
			expect(output).not.toMatch(MOVES);
			expect(output.split(NOTE)).toHaveLength(notes + 1);
			expect(linesOf(output).split("\n Test Files")[0].trim()).toBe(
				[
					...Array(notes).fill(NOTE),
					" ✓ live/slow.test.ts > Orders > Find an order 1ms",
					" ✓ live/slow.test.ts > Orders > Pay an order 1ms",
				]
					.join("\n")
					.trim()
			);
		});
	});

	it("does not print tests that a filter has left out", async () => {
		const { output } = await runVitest(["live/states", "-t", "Not ready|Buy|Log in"], { reporter });
		const lines = linesOf(output).split("\n");
		expect(lines.filter((line) => /^ ?[✓×↓] /.test(line)).map((line) => line.replace(" 1ms", "").trim())).toEqual([
			"× live/states.test.ts > Orders > Checkout > Log in",
			'↓ live/states.test.ts > Orders > Checkout > Buy ["Log in" failed]',
			"↓ live/states.test.ts > Orders > Not ready",
		]);
		expect(output).toMatch(/Tests {2}1 failed \| 9 skipped \(10\)/);
	});
});
