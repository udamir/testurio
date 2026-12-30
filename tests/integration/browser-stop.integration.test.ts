/**
 * T-35: a browser that does not answer when it is closed. The tests freeze their own Chrome, so nothing depends on how
 * busy the machine is.
 */

import { type Browser, definePage } from "@testurio/browser";
import { stopKept, type TestCaseBuilder, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { sleep } from "testurio/internal";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browsersBelow, isAlive } from "../helpers/browser-processes";
import { newBrowser, type Site, startSite } from "../helpers/browser-site";
import { act } from "../helpers/run-case";

let site: Site;
beforeAll(async () => {
	site = await startSite({ "/": "<p id=text>x</p>" });
});
afterAll(() => site.stop());

const frozen: number[] = [];
afterEach(() => {
	for (const pid of frozen.splice(0).filter(isAlive)) process.kill(pid, "SIGKILL");
});

/** The Chrome that has started since `known` does not answer any more */
function freeze(known: readonly number[]): void {
	const [pid] = browsersBelow().filter((candidate) => !known.includes(candidate));
	frozen.push(pid);
	process.kill(pid, "SIGSTOP");
}

/** The browser of the earlier scenario ends now, and what still waits for it hears of that */
async function endOld(signal: "SIGCONT" | "SIGKILL"): Promise<void> {
	const [old] = frozen;
	process.kill(old, signal);
	await expect.poll(() => isAlive(old), { timeout: 20_000 }).toBe(false);
	await sleep(200);
}

/** What a stop gives the pages that are open (ms) */
const PAGES_LIMIT = 1000;

const page = definePage({ path: "/", elements: { text: (tab) => tab.locator("#text") } });

interface Phases extends Partial<TestScenarioConfig> {
	init?: (t: TestCaseBuilder) => void;
	stop?: (t: TestCaseBuilder) => void;
}

function newStage(options: Parameters<typeof newBrowser>[1] = {}) {
	const browser = newBrowser(() => site, options);
	const known = browsersBelow();
	const stop = browser.stop.bind(browser);
	const durations: number[] = [];
	return {
		browser,
		durations,
		/** One that notes in `seen` which browser it has */
		notes: (seen: Set<unknown>) => (t: TestCaseBuilder) => {
			t.use(browser).run("which browser", ({ context }) => void seen.add(context.browser()));
		},
		/** Notes how long the next stop waits before it closes the browser. How long Chrome needs to close is not ours */
		timeWait: (t: TestCaseBuilder) => {
			t.use(browser).run("the browser of this scenario", ({ context }) => {
				const own = context.browser();
				if (!own) throw new Error("no browser");
				const close = own.close.bind(own);
				let start = Number.NaN;
				browser.stop = async () => {
					start = performance.now();
					await stop();
				};
				Object.assign(own, {
					close: () => {
						durations.push(performance.now() - start);
						return close();
					},
				});
			});
		},
		freezeNow: () => freeze(known),
		/** Only the next stop */
		freezeAtStop: () => {
			browser.stop = async () => {
				browser.stop = stop;
				freeze(known);
				const start = performance.now();
				await stop();
				durations.push(performance.now() - start);
			};
		},
		looks: (t: TestCaseBuilder) => {
			t.use(browser).page(page).open().expect("text").toHaveText("x");
		},
		run: async (build: (t: TestCaseBuilder) => void, { init, stop: end, ...config }: Phases = {}) => {
			const scenario = new TestScenario({ name: "stops", components: [browser], ...config });
			if (init) scenario.init(init);
			if (end) scenario.stop(end);
			const { passed, error, warnings, testCases } = await scenario.run(testCase("the test", build));
			return { passed, error, warnings: warnings.map(({ code }) => code), inTest: testCases[0].error };
		},
	};
}

function signIn(t: TestCaseBuilder, browser: Browser): void {
	const cookie = { name: "sid", value: "anna", url: `http://localhost:${site.port}` };
	t.use(browser).run("sign in", ({ context }) => context.addCookies([cookie]));
}

function isSignedIn(t: TestCaseBuilder, browser: Browser): void {
	t.use(browser)
		.run("cookies", ({ context }) => context.cookies())
		.assert("signed in", (cookies) => cookies.some(({ value }) => value === "anna"));
}

const GREEN = { passed: true, error: undefined, warnings: [], inTest: undefined };

describe.skipIf(process.platform === "win32")("T-35: a browser that does not close", () => {
	it.each([
		"SIGCONT",
		"SIGKILL",
	] as const)("is no error, and the next scenario has its own; the old one then gets %s", async (signal) => {
		const { browser, durations, freezeAtStop, looks, run } = newStage();
		freezeAtStop();
		// The page of stop() is open when the browser is to close, and hangs too
		expect(await run(looks, { init: looks, stop: looks })).toEqual(GREEN);
		expect(durations[0]).toBeGreaterThan(2000);
		expect(durations[0]).toBeLessThan(4000);
		expect(isAlive(frozen[0])).toBe(true);

		const init = (t: TestCaseBuilder) => {
			signIn(t, browser);
			act(t, () => endOld(signal));
		};
		expect(await run((t) => isSignedIn(t, browser), { init, stop: looks })).toEqual(GREEN);
	});

	it("a page that still opens at the stop does not take the login of the next scenario", async () => {
		const { browser, freezeNow, looks, run } = newStage();
		const stop = (t: TestCaseBuilder) => {
			act(t, freezeNow);
			t.use(browser).page(page).open();
		};
		const first = await run(looks, { stop, timeout: 3000 });
		expect(first.error).toContain("did not finish within 3000 ms");
		expect(first.error).not.toContain("did not stop cleanly");
		const init = (t: TestCaseBuilder) => {
			signIn(t, browser);
			act(t, () => endOld("SIGCONT"));
		};
		expect(await run((t) => isSignedIn(t, browser), { init, stop: looks })).toEqual(GREEN);
	});

	it("the late end of an init() that has failed does not take it either", async () => {
		const { browser, freezeNow, looks, run } = newStage();
		const breaks = (t: TestCaseBuilder) => {
			looks(t);
			act(t, () => {
				freezeNow();
				throw new Error("no init");
			});
		};
		const first = await run(looks, { init: breaks });
		expect(first.error).toContain("no init");
		expect(first.error).not.toContain("did not stop cleanly");
		const build = (t: TestCaseBuilder) => {
			act(t, () => endOld("SIGKILL"));
			isSignedIn(t, browser);
		};
		expect(await run(build, { init: (t) => signIn(t, browser) })).toEqual(GREEN);
	});

	it("errors and dialogs of a page that lives on are not those of the next scenario", async () => {
		const { browser, looks, run } = newStage();
		const never = () => new Promise<void>(() => {});
		let endBrowser = never;
		const stop = (t: TestCaseBuilder) => {
			const ui = t.use(browser);
			ui.page(page).open();
			ui.run("a close without an answer, and a page that goes on", async ({ page: tab, context }) => {
				const process = context.browser();
				if (!process) throw new Error("no browser");
				endBrowser = process.close.bind(process);
				Object.assign(process, { close: never });
				Object.assign(context, { close: never });
				await tab.evaluate(() => {
					setTimeout("setInterval(() => { setTimeout(() => alert('old')); throw new Error('old'); }, 50)", 1000);
				});
			});
		};
		try {
			expect(await run(looks, { stop })).toEqual(GREEN);
			const seen: string[] = [];
			const init = (t: TestCaseBuilder) => {
				const ui = t.use(browser);
				ui.onPageError().assert(({ message }) => seen.push(message) > 0);
				ui.onDialog().assert(({ message }) => seen.push(message) > 0);
				act(t, () => sleep(1000));
			};
			const second = await run(looks, { init });
			expect(seen).toEqual([]);
			expect(second).toEqual({ ...GREEN, warnings: ["WARN_UNUSED_HOOK", "WARN_UNUSED_HOOK"] });
		} finally {
			await endBrowser();
		}
	});

	it("a login that is copied too late is not that of the next scenario", async () => {
		const { browser, looks, run } = newStage();
		const init = (t: TestCaseBuilder) => {
			signIn(t, browser);
			t.use(browser).run("a slow answer", ({ context }) => {
				const read = context.storageState.bind(context);
				const storageState = async (options?: Parameters<typeof read>[0]) => {
					const storage = await read(options);
					await sleep(6000);
					return storage;
				};
				Object.assign(context, { storageState });
			});
		};
		const first = await run(looks, { init, stopTimeout: 3000 });
		expect(first.error).toContain("no answer within 3000 ms");
		const build = (t: TestCaseBuilder) => {
			act(t, () => sleep(6000));
			t.use(browser)
				.run("cookies", ({ context }) => context.cookies())
				.assert("not signed in", (cookies) => !cookies.some(({ value }) => value === "anna"));
		};
		expect(await run(build)).toEqual(GREEN);
	});

	it("the same for a browser that is kept for the file", async () => {
		const { freezeAtStop, looks, run } = newStage({ lifetime: "file" });
		expect(await run(looks)).toEqual(GREEN);
		freezeAtStop();
		expect(await stopKept("file")).toEqual([]);
		expect(isAlive(frozen[0])).toBe(true);
		expect(await run(looks)).toEqual(GREEN);
		expect(await stopKept("file")).toEqual([]);
	});

	it("a kept browser that does not answer at the end of a scenario is replaced for the next one", async () => {
		const { freezeNow, looks, run } = newStage({ lifetime: "file" });
		// The page of stop() is open, and hangs with the browser
		const stop = (t: TestCaseBuilder) => {
			looks(t);
			act(t, freezeNow);
		};
		expect(await run(looks, { stop })).toEqual(GREEN);
		expect(isAlive(frozen[0])).toBe(true);
		expect(await run(looks, { init: looks })).toEqual(GREEN);
		expect(await stopKept("file")).toEqual([]);
	});

	it("the same when it stops to answer in a test case", async () => {
		const { freezeNow, looks, run } = newStage({ lifetime: "file" });
		const first = await run((t) => {
			looks(t);
			act(t, freezeNow);
		});
		expect(first.inTest).toContain("clearing the hooks failed");
		expect(await run(looks, { init: looks })).toEqual(GREEN);
		expect(await stopKept("file")).toEqual([]);
	});

	it("a kept browser that stops to answer between two scenarios ends the step at its limit", {
		timeout: 60_000,
	}, async () => {
		const { freezeNow, looks, notes, run } = newStage({ lifetime: "file" });
		expect(await run(looks)).toEqual(GREEN);
		freezeNow();
		const second = await run(looks, { init: looks });
		expect(second.error).toContain('Step timeout after 10000ms: Browser "ui" page("open /")');
		const seen = new Set();
		for (const _ of [3, 4, 5]) expect(await run(looks, { init: notes(seen) })).toEqual(GREEN);
		// The page that hangs in the old browser is no reason to replace the new one
		expect(isAlive(frozen[0])).toBe(true);
		expect(seen.size).toBe(1);
		expect(await stopKept("file")).toEqual([]);
	});

	it("a scenario that begins before the end of the one before it waits for its browser", {
		timeout: 60_000,
	}, async () => {
		const before = browsersBelow();
		const { freezeNow, looks, notes, run } = newStage({ lifetime: "run" });
		const stop = (t: TestCaseBuilder) => {
			looks(t);
			act(t, freezeNow);
		};
		// Shorter than the 2.5 s that the browser gives its pages
		const first = await run(looks, { stop, stopTimeout: 1500 });
		expect(first.error).toContain("no answer within 1500 ms");
		const seen = new Set();
		for (const _ of [2, 3]) expect(await run(looks, { init: notes(seen) })).toEqual(GREEN);
		expect(seen.size).toBe(1);
		expect(await stopKept()).toEqual([]);
		await endOld("SIGKILL");
		await expect.poll(() => browsersBelow().filter((pid) => !before.includes(pid)), { timeout: 10_000 }).toEqual([]);
	});

	it("the end of a scenario that was cancelled while it waited does not take the new browser", async () => {
		const before = browsersBelow();
		const { browser, freezeNow, looks, notes, run } = newStage({ lifetime: "file" });
		const clear = browser.clearHooks.bind(browser);
		// The second one begins, and is over while the end of the first one still runs
		browser.clearHooks = async (id) => {
			if (id !== undefined) return clear(id);
			browser.clearHooks = clear;
			const ends = [clear(), browser.resume()];
			await sleep(500);
			await Promise.all([...ends, clear()]);
		};
		const stop = (t: TestCaseBuilder) => {
			looks(t);
			act(t, freezeNow);
		};
		expect(await run(looks, { stop })).toEqual(GREEN);
		const seen = new Set();
		for (const _ of [2, 3]) expect(await run(looks, { init: notes(seen) })).toEqual(GREEN);
		expect(seen.size).toBe(1);
		expect(await stopKept("file")).toEqual([]);
		await endOld("SIGKILL");
		await expect.poll(() => browsersBelow().filter((pid) => !before.includes(pid)), { timeout: 10_000 }).toEqual([]);
	});

	it("the next stop does not wait for the pages of the browser before", async () => {
		const { durations, freezeAtStop, looks, run, timeWait } = newStage();
		freezeAtStop();
		expect(await run(looks, { stop: looks })).toEqual(GREEN);
		expect(await run(looks, { init: timeWait, stop: looks })).toEqual(GREEN);
		expect(isAlive(frozen[0])).toBe(true);
		expect(durations).toHaveLength(2);
		expect(durations[1]).toBeLessThan(PAGES_LIMIT);
	});
});
