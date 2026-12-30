/**
 * T-17, T-18, T-19 and T-32: pictures and traces of failed test cases.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, type BrowserOptions, definePage } from "@testurio/browser";
import type { Page } from "playwright";
import { type TestCaseResult, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newBrowser, newGateway, poll, type Site, startSite } from "../helpers/browser-site";
import { runCase, warningsOf } from "../helpers/run-case";
import { runVitest } from "../helpers/run-vitest";

const FOLDER = path.resolve(import.meta.dirname, "../../temp/browser-files", randomUUID());

let site: Site;
beforeAll(async () => {
	site = await startSite({
		"/": "<p id=text>x</p>",
		"/noise": "<p id=text>x</p><script>setTimeout(() => { throw new Error('boom'); }, 0)</script>",
		"/busy": "<p id=text>x</p><script>setTimeout(() => { for (;;); }, 100)</script>",
	});
});
afterAll(async () => {
	await site.stop();
	rmSync(FOLDER, { recursive: true, force: true });
});

const elements = { text: (page: Page) => page.locator("#text"), missing: (page: Page) => page.locator("#missing") };
const plain = definePage({ path: "/", elements });
const noise = definePage({ path: "/noise", elements });
const busy = definePage({ path: "/busy", elements });

/** Its calls of testCaseFailed() are in the log */
function watched(log: string[], options: Partial<BrowserOptions> = {}): Browser {
	const browser = newBrowser(() => site, { timeout: 300, outputDir: FOLDER, ...options });
	const own = browser.testCaseFailed.bind(browser);
	browser.testCaseFailed = async (id) => {
		log.push("picture");
		return own(id);
	};
	return browser;
}

const filesOf = ({ attachments = [] }: TestCaseResult) => attachments.map(({ name }) => name);

type Build = Parameters<typeof testCase>[1];

/** A test case with an after() that is written to the log */
async function runWithAfter(log: string[], browser: Browser, build: Build, config: Partial<TestScenarioConfig> = {}) {
	const test = testCase("the test", build).after((t) => {
		t.use(browser).run("after", async ({ page }) => {
			log.push("after");
			await page.setContent("<p>after</p>");
		});
	});
	const { testCases } = await new TestScenario({ name: "files", components: [browser], ...config }).run(test);
	return testCases[0];
}

describe("T-17: the picture", () => {
	it("of a failed step is made before after()", async () => {
		const log: string[] = [];
		const browser = watched(log);
		const result = await runWithAfter(log, browser, (t) => {
			t.use(browser).page(plain).open().click("missing");
		});
		expect([log, filesOf(result)]).toEqual([["picture", "after"], ["Screenshot"]]);
		const [file] = result.attachments ?? [];
		expect(path.basename(file.path)).toMatch(/^testurio-the-test-[0-9a-f]{8}\.png$/);
		expect(file.contentType).toBe("image/png");
		expect(readFileSync(file.path).subarray(1, 4).toString()).toBe("PNG");
	});

	it("also when a step of another component failed", async () => {
		const log: string[] = [];
		const browser = watched(log);
		const gateway = newGateway(() => site.port);
		const result = await runWithAfter(
			log,
			browser,
			(t) => {
				t.use(browser).page(plain).open();
				t.use(gateway).waitRequest("poll", poll).timeout(100);
			},
			{ components: [gateway, browser] }
		);
		expect([log, filesOf(result)]).toEqual([["picture", "after"], ["Screenshot"]]);
	});

	it("when a hook or a warning fails the test case", async () => {
		const browser = newBrowser(() => site, { outputDir: FOLDER });
		const build = (t: Parameters<Build>[0]) => {
			t.use(browser).page(noise).open();
			t.use(browser).run("wait", ({ page }) => page.waitForTimeout(100));
		};
		const hook = await runCase([browser], (t) => {
			t.use(browser)
				.onPageError()
				.assert("none", () => false);
			build(t);
		});
		expect([hook.status, filesOf(hook)]).toEqual(["failed", ["Screenshot"]]);
		const warning = await runCase([browser], build, { failOnWarnings: true });
		expect([warning.passed, filesOf(warning)]).toEqual([false, ["Screenshot"]]);
	});

	it("of a failed init() is at each test case that it breaks", async () => {
		const browser = newBrowser(() => site, { timeout: 200, trace: true, outputDir: FOLDER });
		const { testCases } = await new TestScenario({ name: "files", components: [browser] })
			.init((t) => {
				t.use(browser).page(plain).open().click("missing");
			})
			.run(
				testCase("one", () => {}),
				testCase("two", () => {})
			);
		expect(testCases.map((result) => [result.status, filesOf(result)])).toEqual([
			["broken", ["Screenshot", "Trace"]],
			["broken", ["Screenshot", "Trace"]],
		]);
	});

	it("is not made after a cancel, without a page, for a passed test case, or when it is off", async () => {
		const log: string[] = [];
		const cancelled = watched(log, { timeout: 0 });
		const session = new TestScenario({ name: "files", components: [cancelled] }).session();
		await session.start();
		const test = testCase("the test", (t) => {
			t.use(cancelled).page(plain).open();
			t.use(cancelled).run("cancel", async ({ page }) => {
				setTimeout(() => session.cancel(), 50);
				await page.click("#missing");
			});
		});
		const result = await session.runTestCase(test);
		await session.stop();
		expect([result.passed, log, filesOf(result)]).toEqual([false, [], []]);

		const browser = newBrowser(() => site, { timeout: 200, outputDir: FOLDER });
		const noPage = await runCase([browser, newGateway(() => site.port)], (t) => {
			t.use(newGateway(() => site.port, "other"))
				.waitRequest("poll", poll)
				.timeout(50);
		});
		expect([noPage.passed, filesOf(noPage)]).toEqual([false, []]);
		const patient = newBrowser(() => site, { outputDir: FOLDER });
		const passed = await runCase([patient], (t) => {
			t.use(patient).page(plain).open();
		});
		expect([passed.passed, filesOf(passed)]).toEqual([true, []]);
		const off = newBrowser(() => site, { timeout: 200, withoutScreenshots: true });
		const without = await runCase([off], (t) => {
			t.use(off).page(plain).open().click("missing");
		});
		expect([without.passed, filesOf(without), without.warnings]).toEqual([false, [], []]);
	});
});

describe("T-18: the trace", () => {
	it("is kept for a failed test case only", async () => {
		const outputDir = path.join(FOLDER, "trace");
		const patient = newBrowser(() => site, { trace: true, outputDir });
		const passed = await runCase([patient], (t) => {
			t.use(patient).page(plain).open();
		});
		const browser = newBrowser(() => site, { timeout: 200, trace: true, outputDir });
		expect([passed.passed, filesOf(passed), existsSync(outputDir)]).toEqual([true, [], false]);
		const failed = await runCase([browser], (t) => {
			t.use(browser).page(plain).open().click("missing");
		});
		expect(filesOf(failed)).toEqual(["Screenshot", "Trace"]);
		const file = failed.attachments?.[1];
		expect(file?.contentType).toBe("application/vnd.allure.playwright-trace");
		expect(
			readFileSync(file?.path ?? "")
				.subarray(0, 2)
				.toString()
		).toBe("PK");
		expect(readdirSync(outputDir)).toHaveLength(2);
	});

	it("a page that hangs costs its picture, not the time of the test", async () => {
		const browser = newBrowser(() => site, { trace: true, outputDir: FOLDER });
		const result = await runCase([browser], (t) => {
			t.use(browser).page(busy).open();
			t.use(browser).run("wait", ({ signal }) => new Promise((resolve) => setTimeout(resolve, 300, signal)));
			// Only this click is short: under load the page may need longer to open
			t.use(browser).run("click", ({ page }) => page.click("#missing", { timeout: 300 }));
		});
		expect(result.failure?.step).toBe(3);
		expect(filesOf(result)).toEqual(["Trace"]);
		expect(warningsOf(result)).toEqual(["WARN_MODULE_FAILED"]);
		expect(result.warnings[0].message).toMatch(/^Browser "ui" failed in testCaseFailed\(\): .*1500 ?ms/);
		// From the failure on: with a trace, the click itself ends seconds after its limit in Playwright
		const failedAt = result.steps[2].endTime ?? 0;
		expect(failedAt).toBeGreaterThan(0);
		expect(result.endTime - failedAt).toBeLessThan(3000);
		const alone = newBrowser(() => site, { timeout: 300, outputDir: FOLDER });
		const without = await runCase([alone], (t) => {
			t.use(alone).page(busy).open();
			t.use(alone).run("wait", () => new Promise((resolve) => setTimeout(resolve, 300)));
			t.use(alone).page(busy).click("missing");
		});
		expect([filesOf(without), warningsOf(without)]).toEqual([[], ["WARN_MODULE_FAILED"]]);
	});
});

describe("T-32: the folder", () => {
	const OLD = new Date(Date.now() - 3 * 86_400_000);
	const own = ["testurio-pays-12345678.png", "testurio--0a1b2c3d.zip"];
	const foreign = [
		"report.png",
		"testurio-notes.png",
		"testurio-pays-12345678.txt",
		"my-testurio-pays-12345678.png",
		"sub/testurio-pays-12345678.png",
	];

	function fill(folder: string): void {
		mkdirSync(path.join(folder, "sub"), { recursive: true });
		for (const name of [...own, ...foreign]) {
			writeFileSync(path.join(folder, name), "x");
			utimesSync(path.join(folder, name), OLD, OLD);
		}
		writeFileSync(path.join(folder, "testurio-new-12345678.png"), "x");
	}

	const fail = (browser: Browser) =>
		runCase([browser], (t) => {
			t.use(browser).page(plain).open().click("missing");
		});

	it("loses only old files of testurio, once", async () => {
		const outputDir = path.join(FOLDER, "own");
		fill(outputDir);
		const browser = newBrowser(() => site, { timeout: 100, outputDir });
		await fail(browser);
		const left = readdirSync(outputDir, { recursive: true, encoding: "utf8" });
		for (const name of own) expect(left).not.toContain(name);
		for (const name of [...foreign, "testurio-new-12345678.png"]) expect(left).toContain(path.normalize(name));
		expect(left).not.toContain(".gitignore");
		fill(outputDir);
		await fail(browser);
		expect(readdirSync(outputDir)).toContain(own[0]);
	});

	it("the default one is ignored by git", async () => {
		const cwd = path.join(FOLDER, "project");
		mkdirSync(cwd, { recursive: true });
		const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
		try {
			const result = await fail(newBrowser(() => site, { timeout: 100, outputDir: undefined }));
			const folder = path.join(cwd, ".testurio/browser");
			expect(path.dirname(result.attachments?.[0].path ?? "")).toBe(folder);
			expect(readFileSync(path.join(folder, ".gitignore"), "utf8")).toBe("*\n");
		} finally {
			spy.mockRestore();
		}
	});
});

describe("T-19: Vitest and Allure", { timeout: 120_000 }, () => {
	const env = (dir: string) => ({ FILES_DIR: path.join(dir, "files"), ALLURE_DIR: path.join(dir, "allure") });

	it.each(["./reports/reporter.ts", "verbose"])("the reporter %s prints the paths", async (reporter) => {
		const dir = path.join(FOLDER, randomUUID());
		const { output, tests } = await runVitest(["browser/files"], {
			reporter,
			env: { ...env(dir), PLAYWRIGHT_CHROMIUM: process.env.PLAYWRIGHT_CHROMIUM },
		});
		expect([...tests.values()].map(({ status }) => status)).toEqual(["failed", "passed", "failed"]);
		expect(output).toMatch(/testurio-\w*Breaks-[0-9a-f]{8}\.png/);
		expect(output).toMatch(/testurio-init-[0-9a-f]{8}\.zip/);
		if (reporter === "verbose") return;
		const names = readdirSync(path.join(dir, "allure"));
		const results = names
			.filter((name) => name.endsWith("-result.json"))
			.map((name) => JSON.parse(readFileSync(path.join(dir, "allure", name), "utf8")));
		const attached = Object.fromEntries(
			results.map(({ name, attachments }) => [
				name,
				attachments.map((file: Record<string, string>) => `${file.name} ${file.type} ${path.extname(file.source)}`),
			])
		);
		const both = ["Screenshot image/png .png", "Trace application/vnd.allure.playwright-trace .zip"];
		expect(attached).toEqual({ Breaks: both, Works: [], "Broken by init()": both });
	});
});
