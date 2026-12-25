/**
 * The codes of the errors and warnings against their page in the documentation.
 */

import { readFileSync } from "node:fs";
import { CliError } from "@testurio/cli/errors";
import { ERRORS, WARNINGS } from "testurio/internal";
import { describe, expect, it } from "vitest";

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
		const codes = new Set([...Object.keys(ERRORS), ...Object.keys(WARNINGS), ...cli]);
		expect([...sections.keys()].sort()).toEqual([...codes].sort());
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

	it("T-PKG-10: errors of the command line have their class", () => {
		expect(cliCodes.length).toBeGreaterThan(0);
		for (const code of cliCodes) expect(sections.get(code.slice(1, -1))).toContain(`Class \`${CliError.name}\``);
	});
});
