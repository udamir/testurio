/**
 * Where a user sees the warnings of testurio, with the reporter of testurio and without it.
 */

import { describe, expect, it } from "vitest";
import { lineOf, OWN_REPORTER, runVitest } from "../helpers/run-vitest";

const FILE = "reports/unused-mocks.test.ts";
const UNUSED = 'Server "tests server": onRequest("work") was never called.';
const count = (text: string, part: string) => text.split(part).length - 1;

describe("Warnings", { timeout: 60_000 }, () => {
	it("T-44: the reporter of testurio shows them below their tests, once for all tries", async () => {
		const run = await runVitest([FILE, "--retry=1", "-t", "Tests"], { reporter: OWN_REPORTER });

		expect(run.exitCode).toBe(0);
		// Two tests; the second one in both of its tries
		expect(count(run.output, UNUSED)).toBe(2);
		for (const name of ["Unused mock", "Second try"]) {
			expect(run.output).toMatch(new RegExp(`> Tests > ${name} \\d+ms`));
			expect(run.output).toContain(`   ❯ ${FILE}:${lineOf(FILE, `test("${name}"`)}:2 warning\n     ↳ ${UNUSED}`);
		}
		expect(run.output).toMatch(/^ {3}Warnings {2}2$/m);
		expect(run.output).not.toContain("stderr |");
	});

	it("T-44: the default reporter shows them as a text of their test", async () => {
		const run = await runVitest([FILE, "--retry=1", "-t", "Tests"], { reporter: "default" });

		expect(run.exitCode).toBe(0);
		expect(count(run.output, UNUSED)).toBe(2);
		expect(run.output).toContain(`stderr | ${FILE} > Tests > Unused mock\n${UNUSED}`);
		expect(run.output).toContain(`stderr | ${FILE} > Tests > Second try\n${UNUSED}`);
	});

	it.each([
		[OWN_REPORTER, `   ❯ ${FILE} > Hook of init() warning\n     ↳ `],
		["default", `stderr | ${FILE} > Hook of init()\n`],
	])("T-44: one of the scenario, with %s", async (reporter, place) => {
		const run = await runVitest([FILE, "-t", "^Hook of init"], { reporter });

		expect(run.exitCode).toBe(0);
		// T-130: in the lines of the reporter all of the text is below its first line
		const next = `\n${place.endsWith("↳ ") ? " ".repeat(9) : "  "}Arrived instead: `;
		expect(run.output).toContain(`${place}Server "init server": onRequest("work") was never called.${next}`);
	});

	it.each([
		[OWN_REPORTER],
		["default"],
	])("T-45: `failOnWarnings` shows them as errors only, with %s", async (reporter) => {
		const run = await runVitest([FILE, "warnings.test.ts", "-t", "Strict"], { reporter });

		expect(run.exitCode).toBe(1);
		expect(run.named("failed")).toEqual(["Strict > Unused mock"]);
		expect(run.tests.get("Strict > Unused mock")?.errors[0]).toContain('onRequest("work") was never called.');
		expect(run.output).toContain(
			`FAIL  ${FILE} > Strict hook of init()\nError: Server "strict server": onRequest("work") was never called.`
		);
		expect(run.output).not.toContain("↳");
		expect(run.output).not.toContain("stderr |");
		expect(run.output).not.toContain("Warnings  ");
	});
});
