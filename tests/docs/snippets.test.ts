/**
 * The documentation against the code: its examples compile, and it names nothing that does not exist.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { ERRORS, WARNINGS } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { VITEST_ERRORS } from "../../packages/vitest/src/errors";
import { blocksOf, compile, documentationPages, KIT_PAGES, modulesOf, ROOT_DIR, readPage } from "./snippets";

const pages = documentationPages();
/** Pages that show how a test was written before */
const isHistory = (page: string) => page.startsWith("docs-site/migration/") || page === "docs-site/changelog.md";

/** Text of each code */
const texts: Array<[code: string, text: readonly string[]]> = [
	...Object.entries({ ...ERRORS, ...WARNINGS }).map(([code, { text }]): [string, readonly string[]] => [code, text]),
	...Object.entries(VITEST_ERRORS),
];

/** Blocks that are no program. This number may only go down. */
const FRAGMENTS = 3;

describe("examples of the documentation", () => {
	it("T-PKG-06: compile against the packages", () => {
		expect(compile(pages.flatMap((page) => modulesOf(page)))).toEqual([]);
	}, 120_000);

	it("T-PKG-06: a wrong option name is an error with its page and line", () => {
		const text = [
			"```typescript",
			"import { HttpProtocol } from 'testurio';",
			"```",
			"```ts",
			"const protocol = new HttpProtocol({",
			"  timeOut: 5,",
			"});",
			"```",
		].join("\n");
		const errors = compile(modulesOf("page.md", blocksOf("page.md", text)));
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(/^page\.md:6: .*'timeOut' does not exist/);
	}, 120_000);

	it("T-PKG-06: skips only the known fragments", () => {
		// Those of the examples of testurio/extend are wrong uses, which run-examples.test.ts compiles one by one
		const examples = KIT_PAGES.slice(1);
		const others = pages.filter((page) => !examples.includes(page));
		const fragments = others.flatMap((page) => blocksOf(page)).filter((block) => block.fragment);
		expect(fragments).toHaveLength(FRAGMENTS);
	});
});

describe("names in the documentation", () => {
	const removed =
		/test\.wait\(|waitUntil|\bIReporter\b|\bIDataSourceAdapter\b|\bPgAdapter\b|packageName|\bExpress\b|\brecording\b|waitForMessage|TestExecutionOptions|maxPayloadSize/;

	it.each(pages.filter((page) => !isHistory(page)))("T-PKG-08: %s uses no removed name", (page) => {
		const lines = readPage(page).split("\n");
		expect(lines.filter((line) => removed.test(line))).toEqual([]);
	});

	it("T-PKG-08: every code exists", () => {
		const codes = new Set(texts.map(([code]) => code));
		const named = pages.flatMap((page) =>
			(readPage(page).match(/\b(?:ERR|WARN)_[A-Z_]+[A-Z]/g) ?? []).map((code) => ({ page, code }))
		);
		expect(named.length).toBeGreaterThan(codes.size);
		expect(named.filter(({ code }) => !codes.has(code))).toEqual([]);
	});

	it("T-PKG-08: the error reference has every code with the text of the code", () => {
		const page = readPage("docs-site/api/errors.md");
		const missing = texts.filter(([code, text]) => {
			const section = page.split(`### ${code}\n`)[1]?.split("\n### ")[0] ?? "";
			// `{name|text}` has a text of its own for the usual case, and the page shows that one
			const shown = text.join("\n").replaceAll(/\{\w+\|([^}]*)\}/g, "$1");
			return !section.includes(`\`\`\`text\n${shown}\n\`\`\``);
		});
		expect(missing.map(([code]) => code)).toEqual([]);
	});

	it("T-PKG-08: every link inside the documentation has a target", () => {
		const broken = pages.flatMap((page) =>
			[...readPage(page).matchAll(/\]\((\/[^)\s]*|\.{0,2}[^)\s:]*|#[^)\s]*)\)/g)]
				.map(([, link]) => link)
				.filter((link) => !hasTarget(page, link))
				.map((link) => `${page}: ${link}`)
		);
		expect(broken).toEqual([]);
	});
});

function hasTarget(page: string, link: string): boolean {
	if (link.endsWith(".png")) return existsSync(path.join(ROOT_DIR, "docs-site/public", link));
	const [target, anchor] = link.split("#");
	const base = target.startsWith("/") ? path.join("docs-site", target) : path.join(path.dirname(page), target);
	const file =
		target === ""
			? page
			: [base, `${base}.md`, `${base}index.md`].find(
					(name) => name.endsWith(".md") && existsSync(path.join(ROOT_DIR, name))
				);
	if (!file) return false;
	return !anchor || anchorsOf(file).has(anchor);
}

/** Anchors of the headings, as VitePress makes them */
function anchorsOf(page: string): Set<string> {
	const headings = readPage(page)
		.replaceAll(/^```.*?^```/gms, "")
		.matchAll(/^#+ (.+)$/gm);
	return new Set(
		[...headings].map(([, heading]) =>
			heading
				.toLowerCase()
				.replaceAll(/[^\p{L}\p{N}_-]+/gu, "-")
				.replaceAll(/-{2,}/g, "-")
				.replaceAll(/^-|-$/g, "")
		)
	);
}

describe("changelog page", () => {
	it("T-PKG-09: includes CHANGELOG.md and holds no copy", () => {
		const page = readPage("docs-site/changelog.md");
		expect(page).toContain("<!--@include: ../CHANGELOG.md-->");
		expect(page).not.toMatch(/^## \[/m);
	});
});
