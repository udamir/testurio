/**
 * Files that a step of a component of testurio/extend attaches: in which result they are, and that none is lost
 * without a warning. What comes after the end of a test case is not here.
 */

import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ResultAttachment, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { defineComponent } from "testurio/extend";
import { describe, expect, it } from "vitest";
import { Box } from "../helpers/file-box";

/** A file that is there */
const REAL = import.meta.filename;
const FOLDER = import.meta.dirname;
const MISSING = path.join(FOLDER, "no-such-file.txt");
const RELATIVE = "tests/integration/extend-step-files.integration.test.ts";

const file = (name: string, at = REAL): ResultAttachment => ({ name, contentType: "text/plain", path: at });
const namesOf = (attachments: ResultAttachment[] = []) => attachments.map(({ name }) => name);
const messages = (warnings: ReadonlyArray<{ code: string; message: string }> = []) =>
	warnings.map(({ code, message }) => `${code} ${message}`);

interface Tries {
	n: number;
}
const dump = defineComponent({
	kind: "Dump",
	name: "dump",
	steps: (make) => ({
		save: (name: string, at?: string) =>
			make.action(name, ({ attach }) => {
				attach(file(name, at));
			}),
		verify: (name: string) =>
			make.check(name, ({ attach }) => {
				attach(file(name));
				throw new Error("stuck");
			}),
		hang: (name: string) =>
			make.action(name, async ({ attach }) => {
				attach(file(name));
				await sleep(2000, undefined, { ref: false });
			}),
		/** Each time attaches a file. From the second time on it may take long */
		poll: (tries: Tries, slow = 0) =>
			make.call("poll", async ({ attach }) => {
				const n = ++tries.n;
				attach(file(`poll ${n}`));
				if (n > 1 && slow) await sleep(slow, undefined, { ref: false });
				return n;
			}),
		/** Starts work, which attaches its file when the step has ended */
		later: (name: string, ms: number) =>
			make.action(({ attach }) => {
				setTimeout(() => attach(file(name)), ms);
			}),
		wait: (ms: number) => make.action(String(ms), () => sleep(ms)),
	}),
});

type Build = (steps: ReturnType<typeof stepsOf>) => void;
const stepsOf = (test: TestCaseBuilder) => test.use(dump);

async function one(body: Build, config: { timeout?: number; failOnWarnings?: boolean } = {}) {
	const scenario = new TestScenario({ name: "s", components: [dump], ...config });
	const { testCases } = await scenario.run(testCase("one", (test) => body(stepsOf(test))));
	return testCases[0];
}

describe("T-28: attach() in a step", () => {
	it("T-28: the files are in the order of the steps, those of work that a step has started and of after() too", async () => {
		const scenario = new TestScenario({ name: "s", components: [dump] });
		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				stepsOf(test).later("from work", 10);
				stepsOf(test).save("a");
				stepsOf(test).wait(40);
				stepsOf(test).save("b");
			}).after((test) => {
				stepsOf(test).save("after");
			})
		);

		expect(testCases[0].error).toBeUndefined();
		expect(namesOf(testCases[0].attachments)).toEqual(["from work", "a", "b", "after"]);
		expect(testCases[0].attachments?.[1]).toEqual(file("a"));
	});

	it("T-28: the file of a step that fails is kept", async () => {
		const result = await one((p) => {
			p.save("a");
			p.verify("c");
		});

		expect(result.status).not.toBe("passed");
		expect(namesOf(result.attachments)).toEqual(["a", "c"]);
	});

	it("T-28: the files of steps come before those of testCaseFailed(), which gets the name of the test case", async () => {
		const names: string[] = [];
		class Watcher extends Box {
			override async testCaseFailed(id: string, name = ""): Promise<readonly ResultAttachment[]> {
				names.push(name);
				return super.testCaseFailed(id);
			}
		}
		const watcher = new Watcher("box", {
			onTestCaseFailed: () => [file("failed")],
			onStepsEnded: () => [file("ended")],
		});
		const scenario = new TestScenario({ name: "s", components: [dump, watcher] });

		const { testCases } = await scenario.run(testCase("one", (test) => stepsOf(test).verify("step")));

		expect(namesOf(testCases[0].attachments)).toEqual(["step", "failed", "ended"]);
		expect(names).toEqual(["one"]);
	});

	it("T-28: of a call() that is repeated only the files of the last time count", async () => {
		const tries = { n: 0 };

		const result = await one((p) => {
			p.poll(tries).retry((value) => value < 3, { interval: 1 });
		});

		expect(result.error).toBeUndefined();
		expect(namesOf(result.attachments)).toEqual(["poll 3"]);
	});

	it("T-28: when the limit of retry() is over, those of the last time", async () => {
		const tries = { n: 0 };

		const result = await one((p) => {
			p.poll(tries).retry(() => true, { interval: 5, timeout: 40 });
		});

		expect(result.failure?.code).toBe("ERR_RETRY_TIMEOUT");
		expect(namesOf(result.attachments)).toEqual([`poll ${tries.n}`]);
	});

	it("T-28: of a call() that the limit of the test case cuts off, those of the last time that has ended", async () => {
		const result = await one(
			(p) => {
				p.poll({ n: 0 }, 2000).retry(() => true, { interval: 1, timeout: 20_000 });
			},
			{ timeout: 150 }
		);

		expect(result.failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(namesOf(result.attachments)).toEqual(["poll 1"]);
	});

	it("T-28: the file of an action that the limit of the test case cuts off is kept", async () => {
		const result = await one((p) => p.hang("kept"), { timeout: 100 });

		expect(result.failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(namesOf(result.attachments)).toEqual(["kept"]);
	});

	it("T-28: the file of a test case that is cancelled is kept", async () => {
		const session = new TestScenario({ name: "s", components: [dump] }).session();
		await session.start();
		const running = session.runTestCase(
			testCase("cancelled", (test) => {
				stepsOf(test).save("kept");
				stepsOf(test).wait(300);
			})
		);
		await sleep(40);
		session.cancel();

		const result = await running;
		await session.stop();

		expect(result.passed).toBe(false);
		expect(namesOf(result.attachments)).toEqual(["kept"]);
	});

	it("T-28: a file that is not there is a warning with the step, and not in the result", async () => {
		const result = await one((p) => {
			p.save("gone", MISSING);
			p.save("there");
		});

		expect(result.status).toBe("passed");
		expect(namesOf(result.attachments)).toEqual(["there"]);
		expect(messages(result.warnings)).toEqual([
			`WARN_MODULE_FAILED Dump "dump" failed in save(): its file "gone" is not there: ${MISSING}.`,
		]);
	});

	it.each([
		["a relative path", "relative", RELATIVE],
		["a folder", "folder", FOLDER],
	])("T-28: %s is a warning, and not in the result", async (_, name, at) => {
		const result = await one((p) => p.save(name, at));

		expect(result.attachments ?? []).toEqual([]);
		expect(result.warnings.map(({ code }) => code)).toEqual(["WARN_MODULE_FAILED"]);
		expect(result.warnings[0].message).toContain('Dump "dump" failed in save()');
		expect(result.warnings[0].message).toContain(`"${name}"`);
		expect(result.warnings[0].message).toContain(at);
	});

	it("T-28: such a warning fails a test case with failOnWarnings", async () => {
		const result = await one((p) => p.save("gone", MISSING), { failOnWarnings: true });

		expect(result.status).not.toBe("passed");
		expect(result.error).toContain(MISSING);
	});
});

const hidden = (name: string) =>
	`WARN_FILE_NOT_SHOWN Dump "dump" attached "${name}" in save(), and no test case shows it: ${REAL}`;

describe("T-28: attach() in init() and stop()", () => {
	it("T-28: after a good init() and in stop() a warning says where the file is, and does not fail the run", async () => {
		const scenario = new TestScenario({ name: "s", components: [dump], failOnWarnings: true })
			.init((test) => {
				stepsOf(test).save("init");
			})
			.stop((test) => {
				stepsOf(test).save("stop");
			});

		const result = await scenario.run(testCase("one", (test) => stepsOf(test).wait(1)));

		expect(result.passed).toBe(true);
		expect(result.testCases[0].attachments ?? []).toEqual([]);
		expect(messages(result.warnings)).toEqual([hidden("init"), hidden("stop")]);
	});

	it("T-28: the files of an init() that fails are at the test case", async () => {
		const scenario = new TestScenario({ name: "s", components: [dump] }).init((test) => {
			stepsOf(test).save("init");
			stepsOf(test).verify("init check");
		});

		const result = await scenario.run(testCase("one", (test) => stepsOf(test).wait(1)));

		expect(result.testCases[0].failure?.code).toBe("ERR_INIT_FAILED");
		expect(namesOf(result.testCases[0].attachments)).toEqual(["init", "init check"]);
		expect(messages(result.warnings)).toEqual([]);
	});
});

describe("T-28: attach() and the limit of a call()", () => {
	it("T-28: the same when the last time ends with `signal`, before the test case", async () => {
		const tries = { n: 0 };
		const poller = defineComponent({
			kind: "Poller",
			name: "poller",
			steps: (make) => ({
				poll: () =>
					make.call("poll", async ({ attach, signal }) => {
						const n = ++tries.n;
						attach(file(`poll ${n}`));
						if (n > 1) await sleep(2000, undefined, { signal });
						return n;
					}),
			}),
		});

		const { testCases } = await new TestScenario({ name: "s", components: [poller] }).run(
			testCase("one", (test) => {
				test
					.use(poller)
					.poll()
					.retry(() => true, { interval: 1, timeout: 20_000 })
					.timeout(100);
			})
		);

		expect(testCases[0].failure?.code).toBe("ERR_ACTION_TIMEOUT");
		expect(namesOf(testCases[0].attachments)).toEqual(["poll 1"]);
	});

	it("T-28: of a call() that its own limit ends, those of the last time that has ended", async () => {
		const result = await one((p) => {
			p.poll({ n: 0 }, 2000)
				.retry(() => true, { interval: 1, timeout: 20_000 })
				.timeout(150);
		});

		expect(result.failure?.code).toBe("ERR_ACTION_TIMEOUT");
		expect(namesOf(result.attachments)).toEqual(["poll 1"]);
	});
});

describe("T-28: the files of steps and of the end", () => {
	it("T-28: first those of the steps and of after(), then of testCaseFailed(), then of stepsEnded()", async () => {
		const at = (name: string, path = REAL): ResultAttachment => file(name, path);
		const both = defineComponent({
			kind: "Dump",
			name: "both",
			steps: (make) => ({
				save: (name: string) => make.action(name, ({ attach }) => attach(at(name))),
				pause: () => make.action(() => sleep(30)),
				later: (name: string, ms: number) =>
					make.action(({ attach }) => {
						setTimeout(() => attach(at(name)), ms);
					}),
				verify: (name: string) =>
					make.check(name, ({ attach }) => {
						attach(at(name));
						throw new Error("stuck");
					}),
			}),
			testCaseFailed: ({ attach }) => {
				attach(at("failed"));
				attach(at("lost", MISSING));
			},
			stepsEnded: ({ attach }) => attach(at("ended")),
		});
		const scenario = new TestScenario({ name: "s", components: [both] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				const steps = test.use(both);
				steps.later("from work", 5);
				steps.save("a");
				steps.pause();
				steps.verify("b");
				steps.save("not run");
			}).after((test) => test.use(both).save("after"))
		);

		expect(namesOf(testCases[0].attachments)).toEqual(["from work", "a", "b", "after", "failed", "ended"]);
		expect(messages(testCases[0].warnings)).toEqual([
			`WARN_MODULE_FAILED Dump "both" failed in testCaseFailed(): its file "lost" is not there: ${MISSING}.`,
		]);
	});
});
