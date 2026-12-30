/**
 * T-12, T-13 and T-30: which limit ends a step, and that nothing goes on after it.
 */

import inspector from "node:inspector";
import { definePage, type PageSteps } from "@testurio/browser";
import { TestScenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newBrowser, type Site, startSite } from "../helpers/browser-site";
import { runCase } from "../helpers/run-case";

let site: Site;
beforeAll(async () => {
	site = await startSite({
		"/": `<button id=show onclick="late.hidden = false">show</button>
			<button id=late hidden onclick="done.textContent = 'pressed'">late</button>
			<button id=enable onclick="field.disabled = false">enable</button><input id=field disabled><p id=done>no</p>`,
	});
});
afterAll(() => site.stop());

const page = definePage({
	path: "/",
	elements: {
		show: (tab) => tab.locator("#show"),
		late: (tab) => tab.locator("#late"),
		enable: (tab) => tab.locator("#enable"),
		field: (tab) => tab.locator("#field"),
		done: (tab) => tab.locator("#done"),
		missing: (tab) => tab.locator("#missing"),
	},
});

describe("T-12: the smallest limit ends the step", () => {
	it("10 s by default, also for the expect of run()", async () => {
		const browser = newBrowser(() => site, { timeout: undefined });
		const { error, duration } = await runCase([browser], (t) => {
			t.use(browser).page(page).open().click("missing");
		});
		expect(error).toContain("Timeout 10000ms exceeded");
		expect(duration).toBeGreaterThan(9_900);
	});

	it("the one of the component", async () => {
		const browser = newBrowser(() => site, { timeout: 250 });
		const action = await runCase([browser], (t) => {
			t.use(browser).page(page).open().click("missing");
		});
		expect(action.error).toContain("Timeout 250ms exceeded");
		const check = await runCase([browser], (t) => {
			t.use(browser).page(page).open().expect("done").toHaveText("x");
		});
		expect(check.error).toMatch(/Timeout: +250ms/);
		const own = await runCase([browser], (t) => {
			t.use(browser).run("own", ({ page: tab, expect: limited }) => limited(tab.locator("#x")).toBeVisible());
		});
		expect([own.status, own.error]).toEqual(["failed", expect.stringMatching(/Timeout: +250ms/)]);
	});

	it("the one of a call", async () => {
		const browser = newBrowser(() => site);
		const { error } = await runCase([browser], (t) => {
			t.use(browser).page(page).open().click("missing", { timeout: 150 });
		});
		expect(error).toContain("Timeout 150ms exceeded");
	});

	it("the one of the test case", async () => {
		const browser = newBrowser(() => site, { timeout: 0 });
		const build = (work: (steps: PageSteps<typeof page.elements>) => void) =>
			runCase([browser], (t) => work(t.use(browser).page(page).open()), { timeout: 5000 });
		const action = await build((ui) => ui.click("missing"));
		expect([action.failure?.code, action.failure?.step]).toEqual(["ERR_TEST_TIMEOUT", 2]);
		const check = await build((ui) => ui.expect("done").toHaveText("x"));
		expect([check.failure?.code, check.failure?.step]).toEqual(["ERR_TEST_TIMEOUT", 2]);
	});

	it("run() has its own only with timeout()", async () => {
		const browser = newBrowser(() => site, { timeout: 100 });
		const ended: string[] = [];
		const wait = (signal: AbortSignal) =>
			new Promise<void>((resolve) => {
				signal.addEventListener("abort", () => {
					ended.push("aborted");
					resolve();
				});
			});
		const free = await runCase([browser], (t) => {
			t.use(browser).run("longer than an action", ({ page: tab }) => tab.waitForTimeout(400));
		});
		expect(free.error).toBeUndefined();
		const own = await runCase([browser], (t) => {
			// The page opens with the first step, which takes long on a busy machine
			t.use(browser).run("opens", () => {});
			t.use(browser)
				.run("waits", ({ signal }) => wait(signal))
				.timeout(200);
		});
		expect(own.failure?.code).toBe("ERR_STEP_TIMEOUT");
		expect(own.error).toContain('Step timeout after 200ms: Browser "ui" run("waits").');
		const test = await runCase([browser], (t) => t.use(browser).run("waits", ({ signal }) => wait(signal)), {
			timeout: 3000,
		});
		expect(test.failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(ended).toEqual(["aborted", "aborted"]);
	});
});

it("T-13: with a debugger there is no limit", async () => {
	inspector.open(0, "127.0.0.1");
	const told = vi.spyOn(process.stderr, "write").mockReturnValue(true);
	try {
		const browser = newBrowser(() => site, { timeout: 100 });
		const { error } = await runCase([browser], (t) => {
			const ui = t.use(browser);
			ui.page(page).open();
			ui.run("show it later", ({ page: tab }) =>
				tab.evaluate(() => {
					setTimeout("late.hidden = false; setTimeout(() => { done.textContent = 'late' }, 400)", 400);
				})
			);
			ui.page(page).click("late", { trial: true }).expect("done").toHaveText("late");
		});
		expect(error).toBeUndefined();
	} finally {
		inspector.close();
		told.mockRestore();
	}
});

describe("T-30: an action ends with its test case", () => {
	const cases: Record<string, [(ui: PageSteps<typeof page.elements>) => unknown, "show" | "enable"]> = {
		"click(options)": [(ui) => ui.click("late"), "show"],
		"click() with options": [(ui) => ui.click("late", { timeout: 60_000 }), "show"],
		"click() with a signal": [(ui) => ui.click("late", { signal: new AbortController().signal }), "show"],
		"fill(value, options)": [(ui) => ui.fill("field", "typed"), "enable"],
		"dispatchEvent(type, init, options)": [(ui) => ui.dispatchEvent("missing", "click"), "show"],
		"a matcher": [(ui) => ui.expect("done").toHaveText("pressed"), "show"],
		"toHaveAttribute(name)": [(ui) => ui.expect("done").toHaveAttribute("x"), "show"],
		"toHaveAttribute(name, value)": [(ui) => ui.expect("done").toHaveAttribute("x", "y"), "show"],
	};

	it("none of them comes back when the page changes in after()", { timeout: 60_000 }, async () => {
		const browser = newBrowser(() => site, { timeout: 0, withoutScreenshots: true });
		const found: Record<string, string> = {};
		const tests = Object.entries(cases).map(([name, [act, change]]) =>
			testCase(name, (t) => {
				act(t.use(browser).page(page).open());
			}).after((t) => {
				t.use(browser).page(page).click(change);
				t.use(browser)
					.run("look", async ({ page: tab }) => {
						// Longer than the pause of Playwright between two tries, which grows to one second for a check
						await tab.waitForTimeout(1500);
						return `${await tab.locator("#done").innerText()} ${await tab.locator("#field").inputValue()}`;
					})
					.assert((text) => {
						found[name] = text;
					});
			})
		);
		const { testCases } = await new TestScenario({ name: "limits", components: [browser], timeout: 10_000 }).run(
			...tests
		);
		const all = (value: unknown) => Object.fromEntries(Object.keys(cases).map((name) => [name, value]));
		// Step 2 is the action: its page was open
		const ends = testCases.map(({ name, failure }) => [name, { code: failure?.code, step: failure?.step }]);
		expect(Object.fromEntries(ends)).toEqual(all({ code: "ERR_TEST_TIMEOUT", step: 2 }));
		// Nobody sees whether a check still looks: tests/unit/browser-options.test.ts
		expect(found).toEqual(all("no "));
	});

	it("the signal of the test ends it too, and the end of the test case still does", async () => {
		const browser = newBrowser(() => site, { timeout: 0, withoutScreenshots: true });
		const run = (signal: AbortSignal) =>
			runCase(
				[browser],
				(t) => {
					t.use(browser).page(page).open().click("missing", { signal });
				},
				{ timeout: 2000 }
			);
		const own = await run(AbortSignal.timeout(200));
		expect([own.status, own.failure?.code]).toEqual(["broken", undefined]);
		expect(own.error).toMatch(/aborted|TimeoutError/i);
		expect((await run(new AbortController().signal)).failure?.code).toBe("ERR_TEST_TIMEOUT");
	});
});
