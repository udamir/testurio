/**
 * For browser-kit: a browser and a component of testurio/extend. The variable HANGS names who hangs, "page" or
 * "journal". Without it one test fails. FILES_DIR: folder of the files. LIFETIME: of both
 */

import { scenarioTest } from "@testurio/vitest";
import { newBrowser } from "../../../helpers/browser-site";
import { newJournal } from "../../../helpers/journal";
import { record } from "../record";

const { FILES_DIR: folder = "", HANGS, LIFETIME } = process.env;
const lifetime = LIFETIME === "file" ? "file" : "scenario";
const { component: journal } = newJournal({ folder, lifetime, note: record });
const browser = newBrowser(() => ({ port: 1 }), { outputDir: folder, lifetime });
const test = scenarioTest({ components: [browser, journal], stopTimeout: 3000 });

test("Both", (t) => {
	t.use(journal).write("first");
	t.use(browser).run("opens", ({ page }) => page.setContent("<p>x</p>"));
	if (HANGS === "journal") t.use(journal).hangs();
	else
		t.use(browser).run("clicks", async ({ page }) => {
			if (HANGS) record("hangs");
			await page.click("#missing", { timeout: HANGS ? 0 : 200 });
		});
}).after((t) => {
	t.use(browser)
		.run("looks", ({ page }) => page.innerText("p"))
		.assert("still there", (text) => {
			record(`after ${text}`);
		});
	t.use(journal).write("last");
});
