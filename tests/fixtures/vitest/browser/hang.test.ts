/** For browser-signals: a step that never ends, with an open browser */

import { scenarioTest } from "@testurio/vitest";
import { newBrowser } from "../../../helpers/browser-site";
import { record } from "../record";

const browser = newBrowser(() => ({ port: 1 }), { timeout: 0 });
const test = scenarioTest({ components: [browser], stopTimeout: 3000 });

test("Hangs", (t) => {
	t.use(browser).run("hangs", async ({ page }) => {
		await page.setContent("<p>x</p>");
		record("hangs");
		await new Promise(() => {});
	});
}).after((t) => {
	t.use(browser)
		.run("looks", ({ page }) => page.innerText("p"))
		.assert("still there", (text) => {
			record(`after ${text}`);
		});
});
