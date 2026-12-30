/**
 * T-21 and T-22: what happens in a page without a step is told, unless a hook takes it.
 */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { definePage } from "@testurio/browser";
import { type TestResult, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	checkout,
	FILES,
	live,
	newBrowser,
	newGateway,
	type Site,
	startShop,
	startSite,
} from "../helpers/browser-site";
import { Box } from "../helpers/file-box";
import { runCase, warningsOf } from "../helpers/run-case";
import { OWN_REPORTER, runVitest } from "../helpers/run-vitest";

let shop: Site;
let site: Site;
beforeAll(async () => {
	shop = await startShop({ paymentPort: () => 1 });
	site = await startSite({
		"/": "<p id=out>-</p>",
		"/two": `<button id=a onclick="out.textContent = confirm('one') + ' ' + confirm('two')">a</button><p id=out></p>`,
		"/ask": `<button id=a onclick="out.textContent = prompt('Name?', 'anna')">a</button><p id=out></p>`,
		"/noise": "<p id=out>x</p><script>setTimeout(() => { alert('hi'); throw new Error('boom'); }, 0)</script>",
		"/soon": `<button id=a onclick="setTimeout(() => { throw new Error('soon'); }, 0)">a</button>
			<button id=b onclick="setTimeout(() => alert('soon'), 0)">b</button><p id=out>x</p>`,
		"/both": `<button id=a onclick="throw new Error('boom')">a</button><button id=b onclick="alert('hi')">b</button><p id=out>x</p>`,
		"/leave": `<button id=a>a</button><p id=out></p><script>
			a.onclick = () => addEventListener("beforeunload", (event) => event.preventDefault());</script>`,
		"/refused": "<p id=out>x</p><script>new WebSocket('ws://localhost:1/ws?token=abcdef&ticket=xyz12345')</script>",
		"/slow": "<p id=out>x</p><script>new EventSource('/slow-events')</script>",
		"/silent": "<p id=out>x</p><script>new EventSource('/no-events?token=abcdef')</script>",
		"/slow-events": (_, response) => {
			setTimeout(() => response.writeHead(200, { "content-type": "text/event-stream" }).write("data: x\n\n"), 400);
		},
		"/no-events": () => {},
	});
});
afterAll(() => Promise.all([shop.stop(), site.stop()]));

const pageOf = <const P extends string>(path: P) =>
	definePage({
		path,
		elements: {
			a: (page) => page.locator("#a"),
			b: (page) => page.locator("#b"),
			out: (page) => page.locator("#out"),
		},
	});

const browser = newBrowser(() => site);
const pause = { description: "wait", ms: 150 };

type Build = Parameters<typeof testCase>[1];
async function runWith(init: Build, build: Build, config: Partial<TestScenarioConfig> = {}) {
	const scenario = new TestScenario({ name: "warnings", components: [browser], ...config }).init(init);
	return scenario.run(testCase("the test", build));
}

describe("T-21: dialogs", () => {
	it("one without a hook is dismissed and told", async () => {
		const result = await runCase([browser], (t) => {
			t.use(browser).page(pageOf("/two")).open().click("a").expect("out").toHaveText("false false");
		});
		expect(result.error).toBeUndefined();
		expect(result.warnings.map(({ message }) => message.split("\n")[0])).toEqual([
			'Browser "ui": no onDialog() took the confirm "one", so it was dismissed.',
			'Browser "ui": no onDialog() took the confirm "two", so it was dismissed.',
		]);
	});

	it("a hook checks it and answers", async () => {
		const seen: unknown[] = [];
		const result = await runCase([browser], (t) => {
			t.use(browser)
				.onDialog({ matcher: ({ type }) => type === "prompt" })
				.assert("text", (dialog) => seen.push(dialog))
				.accept(() => "bert")
				.assert(({ message }) => message === "Name?");
			t.use(browser).page(pageOf("/ask")).open().click("a").expect("out").toHaveText("bert");
		});
		expect([result.error, result.warnings]).toEqual([undefined, []]);
		expect(seen).toEqual([{ type: "prompt", message: "Name?", defaultValue: "anna" }]);
	});

	it("the first hook that matches answers all, and the other one is told", async () => {
		const both = await runCase([browser], (t) => {
			t.use(browser).onDialog().accept();
			t.use(browser).onDialog().dismiss();
			t.use(browser).page(pageOf("/two")).open().click("a").expect("out").toHaveText("true true");
		});
		expect([both.error, warningsOf(both)]).toEqual([undefined, ["WARN_UNUSED_HOOK"]]);
		const each = await runCase([browser], (t) => {
			t.use(browser)
				.onDialog({ matcher: ({ message }) => message === "one" })
				.accept();
			t.use(browser).onDialog({ matcher: ({ message }) => message === "two" });
			t.use(browser).page(pageOf("/two")).open().click("a").expect("out").toHaveText("true false");
		});
		expect([each.error, each.warnings]).toEqual([undefined, []]);
	});

	it("a hook of the test case comes before that of init(), which is valid for each", async () => {
		const init: Build = (t) => {
			t.use(browser).onDialog().accept();
		};
		const common = await runWith(init, (t) => {
			t.use(browser).page(pageOf("/two")).open().click("a").expect("out").toHaveText("true true");
		});
		expect([common.testCases[0].error, common.testCases[0].warnings]).toEqual([undefined, []]);
		const own = await runWith(init, (t) => {
			t.use(browser).onDialog().dismiss();
			t.use(browser).page(pageOf("/two")).open().click("a").expect("out").toHaveText("false false");
		});
		expect(own.testCases[0].error).toBeUndefined();
	});

	it("a hook that fails still answers, and the test case has failed", async () => {
		const result = await runCase([browser], (t) => {
			t.use(browser)
				.onDialog()
				.assert("never", () => false)
				.accept();
			t.use(browser).page(pageOf("/two")).open().click("a").expect("out").toHaveText("true true");
		});
		expect([result.status, result.error]).toEqual(["failed", expect.stringContaining("Assertion failed: never")]);
		const text = await runCase([browser], (t) => {
			t.use(browser)
				.onDialog()
				.accept(() => {
					throw new Error("no answer");
				});
			t.use(browser).page(pageOf("/ask")).open().click("a").expect("out").toHaveText("");
		});
		expect(text.error).toContain("no answer");
	});

	it("the question before a page is left is accepted, as without testurio", async () => {
		const result = await runCase([browser], (t) => {
			t.use(browser).page(pageOf("/leave")).open().click("a");
			t.use(browser).page(pageOf("/")).open().expect("out").toHaveText("-");
		});
		expect([result.error, warningsOf(result)]).toEqual([undefined, ["WARN_UNEXPECTED_DIALOG"]]);
		expect(result.warnings[0].message).toContain("the beforeunload");
		expect(result.warnings[0].message).toContain("so it was accepted");
	});
});

describe("T-21: errors of the page", () => {
	const crash: Build = (t) => {
		t.use(browser).page(pageOf("/noise")).open();
		t.use(browser).run(pause.description, ({ page }) => page.waitForTimeout(pause.ms));
	};

	it("without a hook it is a warning, and fails with failOnWarnings", async () => {
		const result = await runCase([browser], crash);
		expect(result.status).toBe("passed");
		expect(warningsOf(result)).toEqual(["WARN_UNEXPECTED_DIALOG", "WARN_PAGE_ERROR"]);
		expect(result.warnings[1].message).toBe('Browser "ui": the page threw Error: boom');
		const strict = await runCase([browser], crash, { failOnWarnings: true });
		expect(strict.status).not.toBe("passed");
	});

	it("a hook takes it, one of init() too, and can fail the test case", async () => {
		const taken = await runCase([browser], (t) => {
			t.use(browser).onDialog();
			t.use(browser)
				.onPageError({ matcher: ({ message }) => message === "boom" })
				.assert("is an Error", (error) => error.name === "Error");
			crash(t);
		});
		expect([taken.error, taken.warnings]).toEqual([undefined, []]);
		const common = await runWith((t) => {
			t.use(browser).onDialog();
			t.use(browser).onPageError();
		}, crash);
		expect(common.testCases[0].warnings).toEqual([]);
		const failed = await runCase([browser], (t) => {
			t.use(browser)
				.onPageError()
				.assert("none", () => false);
			crash(t);
		});
		expect([failed.status, failed.error]).toEqual(["failed", expect.stringContaining("Assertion failed: none")]);
	});

	it("a hook without an error, or with a matcher that never fits, is told", async () => {
		const result = await runCase([browser], (t) => {
			t.use(browser).onPageError({ matcher: ({ message }) => message === "another one" });
			crash(t);
		});
		expect(warningsOf(result).sort()).toEqual(["WARN_PAGE_ERROR", "WARN_UNEXPECTED_DIALOG", "WARN_UNUSED_HOOK"]);
	});

	it("one that comes just after the last step is told, and a dialog too", async () => {
		const page = pageOf("/soon");
		const told = await runCase([browser], (t) => {
			t.use(browser).page(page).open().click("a").click("b");
		});
		expect([told.status, warningsOf(told).sort()]).toEqual(["passed", ["WARN_PAGE_ERROR", "WARN_UNEXPECTED_DIALOG"]]);
		const byHook = await runCase([browser], (t) => {
			t.use(browser)
				.onPageError()
				.assert("none", () => false);
			t.use(browser).page(page).open().click("a");
		});
		expect([byHook.status, byHook.error]).toEqual(["failed", expect.stringContaining("Assertion failed: none")]);
		const byDialog = await runCase([browser], (t) => {
			t.use(browser)
				.onDialog()
				.assert("none", () => false);
			t.use(browser).page(page).open().click("b");
		});
		expect([byDialog.status, byDialog.error]).toEqual(["failed", expect.stringContaining("Assertion failed: none")]);
	});

	it("a page that hangs at the end costs not more than half a second", async () => {
		const result = await runCase([browser], (t) => {
			t.use(browser).page(pageOf("/")).open();
			t.use(browser).run("hangs", ({ page }) => {
				void page.evaluate("for (;;);").catch(() => {});
			});
		});
		const last = result.steps.at(-1)?.endTime ?? 0;
		expect(result.status).toBe("passed");
		expect(result.endTime - last).toBeLessThan(1500);
	});
});

describe("T-34: in init() and stop() all of them are warnings of the run", () => {
	const both = pageOf("/both");
	const noise: Build = (t) => {
		t.use(browser).page(both).open().click("a").click("b");
		t.use(browser).run("leaves", ({ page }) => page.goto(`http://localhost:${shop.port}/`));
	};
	const quiet: Build = (t) => {
		t.use(browser).page(pageOf("/")).open();
	};
	const ALL = ["WARN_PAGE_ERROR", "WARN_UNEXPECTED_DIALOG", "WARN_PAGE_LEFT"];
	const codes = ({ warnings }: TestResult) => warnings.map(({ code }) => code);

	const places = { init: { init: noise, stop: quiet }, stop: { init: quiet, stop: noise } };
	for (const [name, { init, stop }] of Object.entries(places)) {
		it(`${name}()`, async () => {
			const run = (config: Partial<TestScenarioConfig>) =>
				new TestScenario({ name: "phases", components: [browser], ...config })
					.init(init)
					.stop(stop)
					.run(testCase("the test", quiet));
			const result = await run({});
			expect([result.passed, codes(result), result.testCases[0].warnings]).toEqual([true, ALL, []]);
			const strict = await run({ failOnWarnings: true });
			expect([strict.passed, strict.testCases[0].passed, codes(strict)]).toEqual([false, true, ALL]);
			expect(strict.error).toContain("the page threw Error: boom");
		});
	}

	it("not what a hook takes, and a hook that fails breaks init(), also when it is slow", async () => {
		const hooks: Build = (t) => {
			t.use(browser).onPageError();
			t.use(browser).onDialog();
		};
		const page: Build = (t) => {
			t.use(browser).page(both).open().click("a").click("b");
		};
		const taken = await new TestScenario({ name: "phases", components: [browser] })
			.init(hooks)
			.init(page)
			.stop(page)
			.run(testCase("the test", quiet));
		expect([taken.passed, taken.warnings]).toEqual([true, []]);
		const slow = await runWith((t) => {
			t.use(browser)
				.onPageError()
				.assert("none", async () => {
					await new Promise((resolve) => setTimeout(resolve, 300));
					return false;
				});
			t.use(browser).page(both).open().click("a");
		}, quiet);
		expect(slow.testCases[0].status).toBe("broken");
		expect(slow.error).toContain("Assertion failed: none");
	});

	it("an init() that fails tells them too", async () => {
		const result = await runWith((t) => {
			t.use(browser).page(both).open().click("a");
			t.use(browser).run("breaks", () => {
				throw new Error("stuck");
			});
		}, quiet);
		expect([result.testCases[0].status, codes(result)]).toEqual(["broken", ["WARN_PAGE_ERROR"]]);
	});

	it("what happens between the end of init() and the close of its page", async () => {
		const late = newBrowser(() => site);
		// The page does it while the last component is asked at the end of init()
		const slow = new Box("slow", {
			onInitEnded: async () => {
				await new Promise((resolve) => setTimeout(resolve, 700));
				return [];
			},
		});
		const result = await new TestScenario({ name: "phases", components: [late, slow] })
			.init((t) => {
				t.use(late).page(pageOf("/")).open();
				t.use(late).run("later", ({ page }) =>
					page.evaluate("void setTimeout(() => { throw new Error('between'); }, 400)")
				);
			})
			.run(testCase("the test", () => {}));
		expect(result.warnings.map(({ message }) => message)).toContain('Browser "ui": the page threw Error: between');
	});

	it.each([OWN_REPORTER, "default"])("the output of Vitest, and Allure (%s)", { timeout: 60_000 }, async (reporter) => {
		const allure = path.join(FILES, `allure-${randomUUID()}`);
		const run = await runVitest(["browser/phases"], {
			reporter,
			env: { ALLURE_DIR: allure, PLAYWRIGHT_CHROMIUM: process.env.PLAYWRIGHT_CHROMIUM },
		});
		expect([...run.tests.values()].map(({ status }) => status)).toEqual(["passed", "passed"]);
		expect(run.exitCode).toBe(1);
		const warnings = ["in init", "in stop"].map((text) => `Browser "ui": the page threw Error: ${text}`);
		for (const text of warnings) {
			// Once as a warning of the first describe(), once as an error of the strict one
			expect(run.output.split(text).length - 1, run.output).toBe(2);
		}
		const file = "browser/phases.test.ts";
		expect(run.output).toContain(
			reporter === "default"
				? `stderr | ${file} > Green\n${warnings[0]}`
				: `❯ ${file} > Green warning\n     ↳ ${warnings[0]}`
		);
		expect(run.output).toContain(`FAIL  ${file} > Strict\nError: ${warnings[0]}`);
		if (reporter === "default") return;
		const results = readdirSync(allure)
			.filter((name) => name.endsWith("-result.json"))
			.map((name) => JSON.parse(readFileSync(path.join(allure, name), "utf8")));
		const broken = results.filter(({ status }) => status !== "passed");
		expect(results).toHaveLength(3);
		expect(broken.map(({ statusDetails }) => statusDetails.message)).toEqual([warnings.join("\n")]);
	});

	it("a kept browser tells those of each scenario once", async () => {
		const kept = newBrowser(() => site, { lifetime: "run" });
		const page: Build = (t) => {
			t.use(kept).page(both).open().click("a");
		};
		const nothing: Build = (t) => {
			t.use(kept).page(both).open();
		};
		const run = (init: Build, stop: Build) =>
			new TestScenario({ name: "phases", components: [kept] }).init(init).stop(stop).run(testCase("the test", nothing));
		try {
			expect(codes(await run(page, nothing))).toEqual(["WARN_PAGE_ERROR"]);
			expect(codes(await run(nothing, nothing))).toEqual([]);
			expect(codes(await run(nothing, page))).toEqual(["WARN_PAGE_ERROR"]);
			expect(codes(await run(nothing, nothing))).toEqual([]);
		} finally {
			await kept.stop();
		}
	});
});

describe("T-22: what the proxy cannot carry", () => {
	it("a WebSocket that is refused, without its query", async () => {
		const result = await runCase([browser], (t) => {
			t.use(browser).page(pageOf("/refused")).open();
			t.use(browser).run("wait", ({ page }) => page.waitForTimeout(200));
		});
		expect(warningsOf(result)).toEqual(["WARN_PAGE_CONNECTION"]);
		expect(result.warnings[0].message).toMatch(
			/^Browser "ui": the WebSocket ws:\/\/localhost:1\/ws of the page does not work: .*ERR_\w+/
		);
		expect(JSON.stringify(result.warnings)).not.toMatch(/abcdef|xyz12345/);
	});

	it("an event stream without an answer, but no slow one", async () => {
		const silent = await runCase([browser], (t) => {
			t.use(browser).page(pageOf("/silent")).open();
		});
		expect(silent.warnings.map(({ message }) => message)).toEqual([
			`Browser "ui": the event stream http://localhost:${site.port}/no-events of the page does not work: no answer within 800 ms.`,
		]);
		const slow = await runCase([browser], (t) => {
			t.use(browser).page(pageOf("/slow")).open().expect("out").toHaveText("x");
		});
		expect([slow.error, slow.warnings]).toEqual([undefined, []]);
	});

	it("an event stream through the proxy, but no WebSocket: that one works", async () => {
		const gateway = newGateway(() => shop.port);
		const page = newBrowser(() => gateway.address);
		const result = await runCase([gateway, page], (t) => {
			t.use(page).page(live).open().expect("ws").toHaveText("echo hello");
		});
		expect([result.error, warningsOf(result)]).toEqual([undefined, ["WARN_PAGE_CONNECTION"]]);
		expect(result.warnings[0].message).toContain("the event stream");
	});

	it("a redirect that leaves the proxy, but not with a hook that corrects it", async () => {
		const gateway = newGateway(() => shop.port);
		const page = newBrowser(() => gateway.address);
		const left = await runCase([gateway, page], (t) => {
			t.use(page).page(checkout).open().click("out").expect("status").toHaveText("new");
		});
		expect(warningsOf(left)).toEqual(["WARN_PAGE_LEFT"]);
		expect(left.warnings[0].message).toMatch(
			new RegExp(`the page is at http://localhost:${shop.port}/ at the end, not at http://localhost:\\d+\\.`)
		);
		const kept = await runCase([gateway, page], (t) => {
			t.use(gateway)
				.onResponse("leave", { method: "GET", path: "/leave" })
				.proxy((response) => ({ ...response, headers: { ...response.headers, location: "/" } }));
			t.use(page).page(checkout).open().click("out").expect("status").toHaveText("new");
		});
		expect([kept.error, kept.warnings]).toEqual([undefined, []]);
	});

	it("a redirect stays in a proxy with keepHost", async () => {
		const gateway = newGateway(() => shop.port, "gateway", { keepHost: true });
		const page = newBrowser(() => gateway.address);
		const result = await runCase([gateway, page], (t) => {
			t.use(page).page(checkout).open().click("out").expect("status").toHaveText("new");
		});
		expect([result.error, result.warnings]).toEqual([undefined, []]);
	});

	it("another origin that the test has checked", async () => {
		const gateway = newGateway(() => shop.port);
		const page = newBrowser(() => gateway.address);
		const result = await runCase([gateway, page], (t) => {
			t.use(page)
				.page(checkout)
				.open()
				.click("out")
				.expect()
				.toHaveURL(() => `http://localhost:${shop.port}/`);
		});
		expect([result.error, result.warnings]).toEqual([undefined, []]);
	});
});
