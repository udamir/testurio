/** For browser-signals: a browser that does not answer when it is closed */

import { scenarioTest } from "@testurio/vitest";
import { browsersBelow } from "../../../helpers/browser-processes";
import { newBrowser } from "../../../helpers/browser-site";
import { record } from "../record";

const browser = newBrowser(() => ({ port: 1 }));
const stop = browser.stop.bind(browser);
browser.stop = async () => {
	const [pid] = browsersBelow();
	process.kill(pid, "SIGSTOP");
	record(`frozen ${pid}`);
	await stop();
};

scenarioTest({ components: [browser] })("Works", (t) => {
	t.use(browser).run("works", ({ page }) => page.setContent("<p>x</p>"));
});
