/**
 * A browser and a component of testurio/extend in the same tests: steps, files of both at a failure, components that
 * are kept, a cancelled run, and withSteps() on a browser.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Tab } from "@testurio/browser";
import { type ResultAttachment, stopKept, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { withSteps } from "testurio/extend";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { browsersBelow, isAlive } from "../helpers/browser-processes";
import {
	charge,
	checkout,
	FILES,
	login,
	newBrowser,
	newPayment,
	type PaymentApi,
	type Site,
	startShop,
} from "../helpers/browser-site";
import { newJournal, type Order } from "../helpers/journal";
import { runCase, runCases } from "../helpers/run-case";
import {
	COMMAND_ENV,
	checkBuilt,
	cleanEnv,
	commandArguments,
	FIXTURES,
	OWN_REPORTER,
	readRecords,
	runVitest,
	TEMP,
} from "../helpers/run-vitest";

const payment = newPayment();
let shop: Site;
let onPaid: (paid: Order) => void = () => {};
const opened: string[] = [];
const newFolder = () => {
	const folder = path.join(FILES, randomUUID());
	opened.push(folder);
	return folder;
};

beforeAll(async () => {
	shop = await startShop({ paymentPort: () => payment.address.port, onPaid: async (paid) => onPaid(paid) });
});
afterEach(async () => {
	onPaid = () => {};
	await stopKept();
});
afterAll(async () => {
	await shop.stop();
	for (const folder of opened) rmSync(folder, { recursive: true, force: true });
});

const namesOf = ({ attachments = [] }: { attachments?: readonly ResultAttachment[] }) =>
	attachments.map(({ name }) => name);
/** Only this click is short: under load a page may need longer to open */
const clickMissing = ({ page }: Tab) => page.click("#missing", { timeout: 200 });
const codesOf = (warnings: ReadonlyArray<{ code: string }>) => warnings.map(({ code }) => code);

describe("steps of both in one test case", { timeout: 60_000 }, () => {
	it("a click, the order that the journal hears of, a check of the page; two test cases at the same time", async () => {
		const browser = newBrowser(() => shop);
		const { component: journal, tell } = newJournal({ folder: newFolder() });
		onPaid = tell;
		const buys = (amount: number) => (t: TestCaseBuilder) => {
			const ui = t.use(browser).page(checkout);
			ui.open().fill("amount", String(amount)).click("pay");
			t.use(payment)
				.onRequest("charge", { ...charge, matcher: ({ body }) => body.amount === amount })
				.mockResponse((): PaymentApi["charge"]["response"] => ({ code: 200, body: { paymentId: `P-${amount}` } }));
			t.use(journal)
				.waitOrder(amount)
				.assert("has the id of the payment", ({ id }) => id === `P-${amount}`);
			ui.expect("status").toHaveText(`Paid P-${amount}`);
		};
		const scenario = new TestScenario({ name: "s", components: [payment, browser, journal] });
		const result = await scenario.run([testCase("ten", buys(10))], [testCase("twenty", buys(20))]);

		expect(result.testCases.map(({ error }) => error)).toEqual([undefined, undefined]);
		expect(codesOf([...result.warnings, ...result.testCases.flatMap(({ warnings }) => warnings)])).toEqual([]);
	});
});

describe("files of both", { timeout: 60_000 }, () => {
	const newBoth = () => {
		const folder = newFolder();
		const browser = newBrowser(() => shop, { outputDir: folder });
		return { browser, journal: newJournal({ folder }).component };
	};

	it("a step of the page fails: the file of the step, the picture and the log", async () => {
		const { browser, journal } = newBoth();
		const result = await runCase([browser, journal], (t) => {
			t.use(journal).save("basket");
			t.use(browser).page(checkout).open();
			t.use(browser).run("clicks", clickMissing);
		});
		expect([result.status, namesOf(result), codesOf(result.warnings)]).toEqual([
			"broken",
			["Saved basket", "Screenshot", "Journal"],
			[],
		]);
		expect((result.attachments ?? []).every((file) => existsSync(file.path))).toBe(true);
	});

	it("a step of the component fails, or an error that it tells of later", async () => {
		const { browser, journal } = newBoth();
		const { testCases } = await runCases([browser, journal], {
			"a step": (t) => {
				t.use(browser).page(checkout).open();
				t.use(journal).breaks();
			},
			later: (t) => {
				t.use(browser).page(checkout).open();
				t.use(journal).failLater();
				t.use(browser).run("waits", ({ page }) => page.waitForTimeout(100));
			},
		});
		expect(testCases.map((result) => [result.error?.split("\n")[0], namesOf(result)])).toEqual([
			[expect.stringContaining("the journal is closed"), ["Screenshot", "Journal"]],
			[expect.stringContaining("the journal is full"), ["Screenshot", "Journal"]],
		]);
	});

	it("failOnWarnings: a warning of one of them gets the files of both, one that comes only at the end none", async () => {
		const { browser, journal } = newBoth();
		const strict = { failOnWarnings: true };
		const ofPage = await runCase(
			[browser, journal],
			(t) => void t.use(browser).page(checkout).open().click("crash"),
			strict
		);
		expect([ofPage.passed, codesOf(ofPage.warnings), namesOf(ofPage)]).toEqual([
			false,
			["WARN_PAGE_ERROR"],
			["Screenshot", "Journal"],
		]);
		const atEnd = await runCase(
			[browser, journal],
			(t) => {
				t.use(browser).page(checkout).open();
				t.use(journal).leave();
			},
			strict
		);
		expect([atEnd.passed, codesOf(atEnd.warnings), namesOf(atEnd)]).toEqual([false, ["journal/LEFT"], []]);
	});

	it("warnings of init() and stop() are told once each, and are no warnings of the test case", async () => {
		const { browser, journal } = newBoth();
		const both = (t: TestCaseBuilder) => {
			t.use(browser).page(checkout).open().click("crash");
			t.use(journal).warns();
		};
		const result = await new TestScenario({ name: "s", components: [browser, journal] })
			.init(both)
			.stop(both)
			.run(testCase("one", (t) => void t.use(browser).page(checkout).open()));
		expect(result.testCases.map(({ passed, warnings }) => [passed, warnings])).toEqual([[true, []]]);
		expect([result.passed, result.error]).toEqual([true, undefined]);
		expect(codesOf(result.warnings).sort()).toEqual([
			"WARN_PAGE_ERROR",
			"WARN_PAGE_ERROR",
			"journal/SHORT",
			"journal/SHORT",
		]);
	});

	it("Vitest names them, and Allure has them", async () => {
		const folder = newFolder();
		const allure = path.join(folder, "allure");
		mkdirSync(folder, { recursive: true });
		const env = { FILES_DIR: folder, ALLURE_DIR: allure };
		const run = await runVitest(["browser/journal"], { reporter: OWN_REPORTER, env });
		expect([run.exitCode, run.named("failed")]).toEqual([1, ["Both"]]);
		for (const text of ["Screenshot", "journal.txt"]) expect(run.output).toContain(text);
		const calls = ["after x", "write last", "close part", "stop journal"];
		expect(run.events.filter((event) => calls.includes(event))).toEqual(calls);
		const results = readdirSync(allure).filter((file) => file.endsWith("-result.json"));
		const [{ attachments }] = results.map((file) => JSON.parse(readFileSync(path.join(allure, file), "utf8")));
		expect(namesOf({ attachments })).toEqual(["Screenshot", "Journal"]);
	});
});

describe("both are kept", { timeout: 60_000 }, () => {
	it("one browser and one journal for two scenarios, each test case with its own page and part", async () => {
		const calls: string[] = [];
		const note = (call: string) => void calls.push(call);
		const browser = newBrowser(() => shop, { lifetime: "run" });
		const { component: journal } = newJournal({ folder: newFolder(), lifetime: "run", note });
		const browsers = new Set<unknown>();
		const seen: string[] = [];
		const once = (name: string) =>
			new TestScenario({ name, components: [browser, journal] }).run(
				testCase(name, (t) => {
					t.use(browser).run("notes", async ({ page, context }) => {
						browsers.add(context.browser());
						await page.goto("/");
						seen.push(await page.evaluate(() => String(localStorage.getItem("mark"))));
						await page.evaluate((mark) => localStorage.setItem("mark", mark), name);
					});
					t.use(journal).write(name);
				})
			);
		const results = [await once("one"), await once("two")];
		expect(results.map(({ passed, error, warnings }) => [passed, error, warnings])).toEqual([
			[true, undefined, []],
			[true, undefined, []],
		]);
		expect([browsers.size, seen]).toEqual([1, ["null", "null"]]);
		expect(await stopKept()).toEqual([]);
		expect(calls).toEqual([
			"start journal",
			...["open part", "write one", "close part", "resume journal"],
			...["open part", "write two", "close part", "stop journal"],
		]);
		await expect.poll(() => browsersBelow(), { timeout: 10_000 }).toEqual([]);
	});
});

describe("a cancelled run", { timeout: 90_000 }, () => {
	it("while the page is waited for: after() runs, no files, and the part of the component closes", async () => {
		const calls: string[] = [];
		const folder = newFolder();
		const browser = newBrowser(() => shop, { timeout: 0, outputDir: folder });
		const { component: journal } = newJournal({ folder, note: (call) => void calls.push(call) });
		const session = new TestScenario({ name: "s", components: [browser, journal] }).session();
		await session.start();
		const test = testCase("one", (t) => {
			t.use(journal).write("first");
			t.use(browser).run("cancels", async ({ page }) => {
				setTimeout(() => session.cancel(), 50);
				await page.click("#missing");
			});
		}).after((t) => t.use(journal).write("last"));
		const result = await session.runTestCase(test);
		const end = await session.stop();
		expect([result.status, namesOf(result), end.warnings]).toEqual(["broken", [], []]);
		expect(calls).toEqual(["start journal", "open part", "write first", "write last", "close part", "stop journal"]);
	});

	it.skipIf(process.platform === "win32").each([
		{ hangs: "page", lifetime: "scenario" },
		{ hangs: "journal", lifetime: "scenario" },
		{ hangs: "journal", lifetime: "file" },
	])("Ctrl+C in testurio run while the $hangs hangs, lifetime $lifetime", async ({ hangs, lifetime }) => {
		checkBuilt(["core", "vitest", "browser"]);
		mkdirSync(TEMP, { recursive: true });
		const recordFile = path.join(TEMP, `${randomUUID()}.jsonl`);
		const { PLAYWRIGHT_CHROMIUM } = process.env;
		const own = { PLAYWRIGHT_CHROMIUM, HANGS: hangs, LIFETIME: lifetime, FILES_DIR: newFolder(), RECORD: recordFile };
		const env = { ...cleanEnv(), ...COMMAND_ENV, ...own };
		const args = commandArguments(["browser/journal"]);
		// In a group of its own, so that all of it gets the signal, as from a terminal
		const child = spawn(process.execPath, args, { cwd: FIXTURES, env, detached: true, stdio: "ignore" });
		const { pid = 0 } = child;
		const closed = new Promise((resolve) => child.once("close", resolve));
		let browsers: number[] = [];
		try {
			const events = () => readRecords(recordFile, { keep: true }).map(({ event }) => event);
			await vi.waitFor(() => expect(events()).toContain("hangs"), 30_000);
			browsers = browsersBelow(pid);
			expect(browsers.length).toBeGreaterThan(0);
			process.kill(-pid, "SIGINT");
			await Promise.race([closed, delay(20_000, undefined, { ref: false })]);
			expect(child.exitCode).toBe(130);
			await vi.waitFor(() => expect(browsers.filter(isAlive)).toEqual([]), 10_000);
			expect(events().slice(events().indexOf("hangs") + 1)).toEqual([
				"after x",
				"write last",
				"close part",
				"stop journal",
			]);
		} finally {
			if (isAlive(pid)) process.kill(-pid, "SIGKILL");
			for (const browser of browsers.filter(isAlive)) process.kill(browser, "SIGKILL");
			rmSync(recordFile, { force: true });
		}
	});
});

describe("withSteps() on a browser", { timeout: 60_000 }, () => {
	const newUser = (lifetime?: "file") => {
		const browser = newBrowser(() => shop, { outputDir: newFolder(), lifetime });
		const user = withSteps(browser, (steps) => ({
			logIn(name: string) {
				steps.page(login).open().fill("user", name).fill("password", "Sup3rS3cret").click("signIn");
				return steps.page(checkout);
			},
		}));
		return { browser, user };
	};

	it("the new step stands beside the own ones, in init() and in a test case", async () => {
		const { user } = newUser();
		const scenario = new TestScenario({ name: "s", components: [user] }).init((t) => {
			t.use(user).logIn("anna").expect("user").toHaveText("anna dark");
		});
		const { testCases, warnings } = await scenario.run([
			testCase("the login of init()", (t) => {
				t.use(user).page(checkout).open().expect("user").toHaveText("anna dark");
			}),
			testCase("its own login", (t) => {
				t.use(user).logIn("bob").expect("user").toHaveText("bob dark");
			}),
		]);
		expect([testCases.map(({ error }) => error), warnings]).toEqual([[undefined, undefined], []]);
	});

	it("a failure has the picture and hides the password, and the name is that of the browser", async () => {
		const { user } = newUser();
		const result = await runCase([user], (t) => {
			t.use(user).logIn("anna");
			t.use(user).run("clicks", clickMissing);
		});
		expect([result.status, namesOf(result)]).toEqual(["broken", ["Screenshot"]]);
		expect(result.error).toContain('Browser "ui"');
		expect(JSON.stringify(result)).not.toContain("Sup3rS3cret");
		expect(result.steps.map(({ passed }) => passed)).toEqual([true, true, true, true, false]);
	});

	it("it is the same browser: listed twice is an error, use() takes either, and it can be kept", async () => {
		const { browser, user } = newUser("file");
		expect(() => new TestScenario({ name: "s", components: [browser, user] })).toThrow("listed twice");
		const browsers = new Set<unknown>();
		const looks = (t: TestCaseBuilder) => {
			t.use(browser).run("notes", ({ context }) => void browsers.add(context.browser()));
			t.use(user).logIn("anna").expect("user").toHaveText("anna dark");
		};
		for (const name of ["one", "two"]) {
			const { passed, error } = await runCase([user], looks, { name });
			expect([passed, error]).toEqual([true, undefined]);
		}
		expect(browsers.size).toBe(1);
		expect(await stopKept("file")).toEqual([]);
	});
});
