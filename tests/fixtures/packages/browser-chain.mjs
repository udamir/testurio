/**
 * Runs in a project that has the packed packages installed. Breaks one call of a chain after the other, and prints
 * the lines that the errors name, as JSON.
 */

import { createServer } from "node:http";
import { Browser, definePage } from "@testurio/browser";
import { TestScenario, testCase } from "testurio";

const server = createServer((_, response) => {
	response.writeHead(200, { "content-type": "text/html" }).end("<input id=field><p id=text>x</p>");
});
await new Promise((resolve) => server.listen(0, "localhost", resolve));

const browser = new Browser("ui", {
	targetAddress: { host: "localhost", port: server.address().port },
	launch: JSON.parse(process.env.LAUNCH),
	// Also the calls that do not break must end within it, on a machine that is busy
	timeout: 2000,
	withoutScreenshots: true,
});
const page = definePage({ path: "/", elements: { one: (tab) => tab.locator("#field"), none: (tab) => tab.locator("#none") } });

const lines = [];
for (const broken of [0, 1, 2, 3]) {
	const element = (index) => (index === broken ? "none" : "one");
	const { testCases } = await new TestScenario({ name: "chain", components: [browser] }).run(
		testCase("one", (t) => {
			t.use(browser)
				.page(page)
				.open()
				.fill(element(0), "a")
				.click(element(1))
				.expect(element(2))
				.toHaveValue("a")
				.innerText(element(3));
		})
	);
	lines.push(/browser-chain\.mjs:(\d+)/.exec(testCases[0].error)?.[1]);
}
server.close();
console.log(JSON.stringify(lines));
