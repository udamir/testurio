/**
 * A payment terminal built with testurio/extend: chains that give the steps back, a question that waits for its
 * answer, a state that init() leaves, and what the module does when a test case fails.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { inspect } from "node:util";
import { type ResultAttachment, type TestCaseBuilder, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { defineComponent, event } from "testurio/extend";
import { afterAll, describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { OWN_REPORTER, runVitest, TEMP } from "../helpers/run-vitest";
import { terminal } from "../kit/terminal";

const FOLDER = path.resolve(import.meta.dirname, "../../temp/extend-terminal", randomUUID());
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));

const parts = {
	amount: "field",
	password: "field",
	status: "text",
	pay: "key",
	late: "key",
	missing: "key",
	break: "key",
} as const;
const make = (options: { log?: string[]; isPlugged?: boolean } = {}) =>
	terminal("till", { parts, dir: FOLDER, ...options });
type Till = ReturnType<typeof make>;
const stepsOf = (test: TestCaseBuilder, till: Till) => test.use(till);
type Steps = ReturnType<typeof stepsOf>;

async function one(
	body: (till: Steps) => void,
	{ init, ...config }: Partial<TestScenarioConfig> & { init?: (till: Steps) => void } = {}
) {
	const till = make();
	const scenario = new TestScenario({ name: "s", ...config, components: [till] });
	if (init) scenario.init((test) => init(stepsOf(test, till)));
	const result = await scenario.run(testCase("one", (test) => body(stepsOf(test, till))));
	return { result: result.testCases[0], ofRun: result.warnings };
}

const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const codes = (list: ReadonlyArray<{ code: string }> = []) => list.map(({ code }) => code);
const screens = (result: { attachments?: ResultAttachment[] }) =>
	(result.attachments ?? []).map((file) => readFileSync(file.path, "utf8"));

describe("T-27: a question of the terminal", () => {
	it("T-27: the first hook with an answer decides", async () => {
		const { result } = await one((till) => {
			till.onQuestion().yes();
			till.onQuestion().no();
			till.press("pay").expect("status").toShow("paid");
		});

		expect(textOf(result.error)).toBe("");
		expect(result.warnings).toEqual([]);
	});

	it("T-27: a first hook that only checks leaves the answer to the second", async () => {
		const asked: string[] = [];

		const { result } = await one((till) => {
			till.onQuestion().assert("text", ({ message }) => asked.push(message) > 0);
			till.onQuestion().yes();
			till.press("pay").expect("status").toShow("paid");
		});

		expect(textOf(result.error)).toBe("");
		expect(asked).toEqual(["Pay now?"]);
		expect(result.warnings).toEqual([]);
	});

	it("T-27: a hook of the test case answers before that of init()", async () => {
		const { result, ofRun } = await one(
			(till) => {
				till.onQuestion().no();
				till.press("pay").expect("status").toShow("cancelled");
			},
			{ init: (till) => till.onQuestion().yes() }
		);

		expect(textOf(result.error)).toBe("");
		expect([...result.warnings, ...(ofRun ?? [])]).toEqual([]);
	});

	it("T-27: a hook of init() answers when that of the test case only checks", async () => {
		const { result } = await one(
			(till) => {
				till.onQuestion().assert(() => true);
				till.press("pay").expect("status").toShow("paid");
			},
			{ init: (till) => till.onQuestion().yes() }
		);

		expect(textOf(result.error)).toBe("");
		expect(result.warnings).toEqual([]);
	});

	it("T-27: with no answer the module says no, and the hooks have handled it", async () => {
		const { result } = await one((till) => {
			till.onQuestion();
			till.press("pay").expect("status").toShow("cancelled");
		});

		expect(textOf(result.error)).toBe("");
		expect(result.warnings).toEqual([]);
	});

	it("T-27: drop() of a question is the own code of the module with a fix", async () => {
		const { result } = await one((till) => {
			till.onQuestion().drop();
			till.press("pay").expect("status").toShow("cancelled");
		});

		expect(result.failure?.code).toBe("terminal/QUESTION_DROPPED");
		expect(textOf(result.error)).toContain("Fix: use no()");
		expect(result.steps.map(({ status }) => status)).toEqual(["passed", "passed", "passed"]);
	});
});

describe("T-27: chains of the terminal", () => {
	it("T-27: a value is checked twice, and the chain goes on", async () => {
		const { result } = await one((till) => {
			till
				.type("amount", "12")
				.read("amount")
				.assert("first", (value) => value.length === 2)
				.assert("second", (value) => value === "13")
				.press("pay");
		});

		expect(textOf(result.error)).toMatch(/^Assertion failed: second/);
		expect(result.steps).toHaveLength(3);
	});

	it("T-27: a check without a matcher fails with the own code", async () => {
		const { result } = await one((till) => {
			till.expect("status");
		});

		expect(result.failure?.code).toBe("terminal/NO_MATCHER");
		expect(textOf(result.error)).toContain('expect("status")');
	});

	it("T-27: the values of a check of a password are not shown", async () => {
		const { result } = await one((till) => {
			till.type("password", "hunter2").expect("password").toShow("hunter3");
		});

		expect(result.status).toBe("failed");
		expect(inspect(result, { depth: 20 }) + JSON.stringify(result)).not.toMatch(/hunter[23]/);
	});
});

describe("T-27: an action that waits", () => {
	it.each([
		["its test case", { timeout: 80 }, "ERR_TEST_TIMEOUT"],
		["its own limit", {}, undefined],
	])("T-27: nothing is pressed after the end of %s", async (_, config, code) => {
		const till = make();
		const pressed: string[] = [];
		const scenario = new TestScenario({ name: "s", components: [till], ...config });

		const { testCases } = await scenario.run(
			testCase("late", (test) => test.use(till).press("late", { timeout: code ? 5000 : 40 })).after((test) => {
				test.use(till).run("enable", async ({ device }) => {
					device.texts.set("enabled", "");
					await sleep(60);
					pressed.push(device.texts.get("pressed") ?? "nothing");
				});
			})
		);

		expect(testCases[0].status).not.toBe("passed");
		expect(testCases[0].failure?.code === "ERR_TEST_TIMEOUT").toBe(code !== undefined);
		expect(pressed).toEqual(["nothing"]);
	});
});

describe("T-27: settings of init(), and test cases at once", () => {
	it("T-27: what init() has set is the start of each test case, and stop() has the part of init()", async () => {
		const log: string[] = [];
		const till = make({ log });
		const seen: string[] = [];
		const look = (test: TestCaseBuilder) => {
			test.use(till).run("look", ({ device }) => {
				seen.push(`${device.settings.get("shop")}`);
				device.settings.set("shop", "changed");
			});
		};
		const scenario = new TestScenario({ name: "s", components: [till] });
		scenario.init((test) => void test.use(till).run("set", ({ device }) => device.settings.set("shop", "A")));
		scenario.stop(look);

		const result = await scenario.run([testCase("one", look), testCase("two", look)]);

		expect(result.passed).toBe(true);
		expect(seen).toEqual(["A", "A", "A"]);
		expect(log.filter((entry) => entry === "open")).toHaveLength(3);
		expect(log.filter((entry) => entry === "close")).toHaveLength(3);
	});

	it("T-27: five test cases at once each find their own payment by the id of the test case", async () => {
		const payment = event<{ mark?: string }>("payment");
		const till = make();
		const bank = defineComponent({
			kind: "Bank",
			name: "bank",
			start: ({ emit }) => emit,
			steps: (steps) => ({
				receive: (read: () => { mark?: string }) =>
					steps.action(async ({ state }) => {
						await state(payment, read());
					}),
				waitPayment: (matcher: (message: { mark?: string }) => boolean) => steps.wait(payment, { matcher }),
			}),
		});
		const taken: Array<string | undefined> = [];
		const scenario = new TestScenario({ name: "s", components: [till, bank] });

		const result = await scenario.run(
			...["a", "b", "c", "d", "e"].map((name, index) =>
				testCase(name, (test) => {
					const [device, account] = [test.use(till), test.use(bank)];
					let mark: string | undefined;
					device.run("mark", (tools) => {
						mark = tools.device.mark;
					});
					device.run("wait", () => sleep(30 - index * 5));
					account.receive(() => ({ mark }));
					account
						.waitPayment(device.isMine)
						.timeout(400)
						.assert("mine", (message) => taken.push(message.mark) > 0 && message.mark === mark);
				})
			)
		);

		expect(result.testCases.map(({ error }) => textOf(error))).toEqual(["", "", "", "", ""]);
		expect(new Set(taken).size).toBe(5);
		expect(taken).not.toContain(undefined);
	});
});

describe("T-27: files and warnings of the module", () => {
	it("T-27: the file of a failed test case shows the state before after()", async () => {
		const till = make();
		const scenario = new TestScenario({ name: "s", components: [till] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => void test.use(till).type("amount", "7").press("missing")).after((test) => {
				test.use(till).type("amount", "cleaned");
			})
		);

		expect(screens(testCases[0])).toHaveLength(1);
		expect(screens(testCases[0])[0]).toContain('"7"');
		expect(screens(testCases[0])[0]).not.toContain("cleaned");
	});

	it("T-27: a failure found at the end is told while the part is open", async () => {
		const { result } = await one((till) => {
			till.onFault().assert("none", () => false);
			till.press("break");
		});

		expect(result.status).toBe("failed");
		expect(screens(result)).toHaveLength(1);
		expect(screens(result)[0]).not.toContain("CLOSED");
	});

	it("T-27: a warning that fails a test case with failOnWarnings is such a failure too", async () => {
		const { result } = await one((till) => till.press("break"), { failOnWarnings: true });

		expect(result.status).toBe("failed");
		expect(screens(result)).toHaveLength(1);
	});

	it("T-27: a warning of stepsEnded(), while the part is still open", async () => {
		const { result } = await one((till) => {
			till.run("print", ({ device }) => {
				device.texts.set("receipt", "");
			});
		});

		expect(result.status).toBe("passed");
		expect(result.warnings.map(({ code, message }) => `${code} ${message}`)).toEqual([
			'terminal/RECEIPT Terminal "till": a receipt was left',
		]);
	});

	it("T-27: a hook alone opens no part", async () => {
		const log: string[] = [];
		const till = make({ log });
		const scenario = new TestScenario({ name: "s", components: [till] });

		const result = await scenario.run(testCase("one", (test) => void test.use(till).onQuestion().yes()));

		expect(result.passed).toBe(true);
		expect(log).toEqual([]);
	});

	it("T-27: warnings of init() are warnings of the run", async () => {
		const { result, ofRun } = await one((till) => void till.menu("main"), {
			init: (till) => void till.press("break").press("pay"),
		});

		expect(result.warnings).toEqual([]);
		expect(codes(ofRun)).toEqual(["terminal/FAULT", "terminal/QUESTION"]);
	});

	it("T-27: an error of start() has its own code and fix", async () => {
		const till = make({ isPlugged: false });
		const scenario = new TestScenario({ name: "s", components: [till] });

		const { testCases } = await scenario.run(testCase("one", (test) => void test.use(till).menu("main")));

		expect(testCases[0].failure?.code).toBe("terminal/NOT_PLUGGED");
		expect(textOf(testCases[0].error)).toContain("Fix: plug it in.");
	});
});

/** Names of the attachments by the name of the test, of a results folder of Allure */
function attachedOf(resultsDir: string): Record<string, string[]> {
	return Object.fromEntries(
		readdirSync(resultsDir)
			.filter((file) => file.endsWith("-result.json"))
			.map((file) => {
				const { name, attachments = [] } = JSON.parse(readFileSync(path.join(resultsDir, file), "utf8"));
				const names: string[] = attachments.map((attachment: { name: string }) => attachment.name);
				return [name, names];
			})
	);
}

describe("T-27: a component that only looks at failures, with scenarioTest()", () => {
	it.each([
		"default",
		"@testurio/vitest/reporter",
	])("T-27: Vitest with the reporter %s names its file at the test that fails", async (reporter) => {
		const dir = path.join(TEMP, randomUUID());
		mkdirSync(dir, { recursive: true });

		const run = await runVitest(["extend/observer"], { reporter, env: { FILES_DIR: dir } });

		expect(run.named("failed"), run.output).toEqual(["Observer > fails"]);
		expect(run.named("passed"), run.output).toEqual(["Observer > passes"]);
		expect(run.output.replaceAll("\\", "/")).toContain(`${path.basename(dir)}/lines.log`);
		expect(run.output).toContain("only the last lines.");
		rmSync(dir, { recursive: true, force: true });
	});

	it("T-27: the report of Allure has the file at the test that fails", async () => {
		const dir = path.join(TEMP, randomUUID());
		const resultsDir = path.join(dir, "allure");
		mkdirSync(dir, { recursive: true });

		const run = await runVitest(["extend/observer"], {
			reporter: OWN_REPORTER,
			env: { FILES_DIR: dir, ALLURE_DIR: resultsDir },
		});

		const attached = attachedOf(resultsDir);
		const names = Object.values(attached).flat();
		expect(names, run.output).toHaveLength(1);
		expect(names[0]).toMatch(/^Logs of .*fails$/);
		rmSync(dir, { recursive: true, force: true });
	});
});
