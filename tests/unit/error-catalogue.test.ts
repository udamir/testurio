/**
 * The codes of the errors and warnings against their page in the documentation.
 */

import { readFileSync } from "node:fs";
import { CliError } from "@testurio/cli/errors";
import { UsageError } from "testurio";
import { ERRORS, WARNINGS } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { VITEST_ERRORS, vitestError } from "../../packages/vitest/src/errors";

const page = readFileSync("docs-site/api/errors.md", "utf8");
/** Code and text of every section. The heading is the anchor of its code. */
const sections = new Map(
	page
		.split(/^### /m)
		.slice(1)
		.map((section) => [section.slice(0, section.indexOf("\n")).trim(), section] as const)
);
const cliCodes = readFileSync("packages/cli/src/errors.ts", "utf8").match(/"CLI_\w+"/g) ?? [];

describe("error page", () => {
	it("T-PKG-10: has a section for every code, and for nothing else", () => {
		const cli = cliCodes.map((code) => code.slice(1, -1));
		const codes = new Set([...Object.keys(ERRORS), ...Object.keys(WARNINGS), ...Object.keys(VITEST_ERRORS), ...cli]);
		expect([...sections.keys()].sort()).toEqual([...codes].sort());
	});

	it.each([
		"ERR_EVENT_TWICE",
		"WARN_MODULE_FAILED",
		"WARN_FILE_NOT_SHOWN",
	])("T-22: %s of testurio/extend is a code with its section", (code) => {
		expect(Object.keys({ ...ERRORS, ...WARNINGS })).toContain(code);
		expect(sections.get(code)).toBeDefined();
	});

	/** adapter-kafka has a class of its own, which extends that of the catalogue */
	const special: Record<string, string> = { ERR_JOIN_TIMEOUT: "ConsumerJoinTimeoutError" };

	it.each(Object.entries(ERRORS))("T-PKG-10: %s has a text, and the class that the page names", (code, {
		type,
		text,
	}) => {
		expect(text.join("").trim()).not.toBe("");
		expect(sections.get(code)).toContain(`Class \`${special[code] ?? type}\``);
	});

	it.each(Object.keys(VITEST_ERRORS))("T-PKG-10: %s of @testurio/vitest is a UsageError with its code", (name) => {
		expect(sections.get(name)).toContain("Class `UsageError`");
	});

	it("T-HOK-35: an error of @testurio/vitest leaves out the lines without a value", () => {
		const details = { componentType: "Server", component: "proxy", isolation: "isolate: false," };
		const error = vitestError("ERR_KEPT_ISOLATED", details);
		expect(error).toBeInstanceOf(UsageError);
		expect(error).toMatchObject({ code: "ERR_KEPT_ISOLATED", details });
		expect(error.message).toMatch(/^Server "proxy" has lifetime "run"[\s\S]*\n {4}isolate: false,$/);
	});

	it("T-PKG-10: errors of the command line have their class", () => {
		expect(cliCodes.length).toBeGreaterThan(0);
		for (const code of cliCodes) expect(sections.get(code.slice(1, -1))).toContain(`Class \`${CliError.name}\``);
	});
});
