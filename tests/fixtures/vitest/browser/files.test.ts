/** For browser-files: pictures and traces in the output. FILES_DIR: their folder */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { newBrowser } from "../../../helpers/browser-site";

const browser = newBrowser(() => ({ port: 1 }), { timeout: 200, trace: true, outputDir: process.env.FILES_DIR });

describe("Files", () => {
	const test = scenarioTest({ components: [browser] });
	test("Breaks", (t) => {
		t.use(browser).run("breaks", ({ page }) => page.click("#missing"));
	});
	test("Works", (t) => {
		t.use(browser).run("works", ({ page }) => page.setContent("<p>x</p>"));
	});
});

describe("Files of init()", () => {
	const test = scenarioTest({
		components: [browser],
		init: (t) => {
			t.use(browser).run("breaks", ({ page }) => page.click("#missing"));
		},
	});
	test("Broken by init()", () => {});
});
