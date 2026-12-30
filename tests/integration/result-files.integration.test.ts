/**
 * Files at the results, and what a component on BaseComponent is told about the end of the steps.
 */

import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { AllureReporter } from "@testurio/reporter-allure";
import {
	type IAsyncClientAdapter,
	type ResultAttachment,
	scenario,
	type TestCaseBuilder,
	type TestReporter,
	type TestResult,
	TestScenario,
	type TestScenarioConfig,
	type TestWarning,
	testCase,
} from "testurio";
import { afterAll, describe, expect, it } from "vitest";
import { newAddress, newClient, newServer } from "../helpers/async-pairs";
import { Box, type BoxOptions, PNG, pngFile, TEXT, textFile, ZIP, zipFile } from "../helpers/file-box";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { type ReportedRun, runReported } from "../helpers/reported";
import { runVitest, TEMP } from "../helpers/run-vitest";

const FOLDER = path.resolve(import.meta.dirname, "../../temp/result-files", randomUUID());
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));

/** A new folder for the files of one test */
const folder = () => path.join(FOLDER, randomUUID());

type Build = (test: TestCaseBuilder) => void;

const works =
	(box: Box): Build =>
	(test) => {
		test.use(box).run("works");
	};

const breaks =
	(box: Box): Build =>
	(test) => {
		test.use(box).run("breaks", () => {
			throw new Error("stuck");
		});
	};

interface Run {
	build?: Build;
	init?: Build;
	config?: Partial<TestScenarioConfig>;
	reporters?: TestReporter[];
}

/** A run with one test case, "one" */
function runBox(box: Box, { build = works(box), init, config, reporters = [] }: Run = {}): Promise<TestResult> {
	const run = new TestScenario({ name: "s", components: [box], ...config });
	if (init) run.init(init);
	for (const reporter of reporters) run.addReporter(reporter);
	return run.run(testCase("one", build));
}

const messages = (warnings: readonly TestWarning[]) => warnings.map(({ code, message }) => `${code} ${message}`);

const never = () => new Promise<never>(() => {});

interface AllureResult {
	name: string;
	status: string;
	attachments: Array<{ name: string; type: string; source: string }>;
}

function allureResults(resultsDir: string): AllureResult[] {
	return readdirSync(resultsDir)
		.filter((name) => name.endsWith("-result.json"))
		.map((name): AllureResult => JSON.parse(readFileSync(path.join(resultsDir, name), "utf8")))
		.sort((one, two) => one.name.localeCompare(two.name));
}

const contentOf = (resultsDir: string, source: string) => readFileSync(path.join(resultsDir, source));

describe("files at a result", () => {
	it("T-12: a file of testCaseFailed() and of stepsEnded() is at the result of its test case", async () => {
		const files = folder();
		const [picture, trace] = [pngFile(files), zipFile(files)];
		const box = new Box("box", { onTestCaseFailed: () => [picture], onStepsEnded: () => [trace] });
		const run = new TestScenario({ name: "s", components: [box] });

		const result = await run.run(
			testCase("fails", breaks(box)).after((test) => {
				test.use(box).run("cleans up");
			})
		);

		const [failed] = result.testCases;
		expect(failed.status).toBe("broken");
		expect(failed.attachments).toHaveLength(2);
		expect(failed.attachments).toEqual(expect.arrayContaining([picture, trace]));
		expect(failed.warnings).toEqual([]);
		// The failure is told before after(), the end of the steps after it
		expect(box.log).toEqual([
			"box started",
			"breaks",
			"testCaseFailed",
			"cleans up",
			"stepsEnded failed=true",
			"box stopped",
		]);
	});

	it("T-12: a test case that passes is not told as failed, and has the file of stepsEnded()", async () => {
		const trace = zipFile(folder());
		const box = new Box("box", { onStepsEnded: () => [trace] });

		const result = await runBox(box);

		expect(result.testCases[0].passed).toBe(true);
		expect(result.testCases[0].attachments).toEqual([trace]);
		expect(box.log).toEqual(["box started", "works", "stepsEnded failed=false", "box stopped"]);
	});

	it("T-12: Allure gets the files with their type and ending, after those of a failed step", async () => {
		const [files, resultsDir] = [folder(), folder()];
		const box = new Box("box", {
			onTestCaseFailed: () => [pngFile(files)],
			// No entry in the list of types of the writer: the ending comes from the path
			onStepsEnded: () => [textFile(files), zipFile(files)],
		});

		await runBox(box, { build: breaks(box), reporters: [new AllureReporter({ resultsDir })] });

		const [one] = allureResults(resultsDir);
		const attached = Object.fromEntries(one.attachments.map((file) => [file.name, file]));
		expect(one.attachments).toHaveLength(3);
		expect(attached.Screenshot).toMatchObject({ type: "image/png" });
		expect(attached.Screenshot.source).toMatch(/-attachment\.png$/);
		expect(attached.Log).toMatchObject({ type: "text/plain" });
		expect(attached.Log.source).toMatch(/-attachment\.txt$/);
		expect(attached.Trace).toMatchObject({ type: "application/zip" });
		expect(attached.Trace.source).toMatch(/-attachment\.zip$/);
		expect(contentOf(resultsDir, attached.Screenshot.source)).toEqual(PNG);
		expect(contentOf(resultsDir, attached.Log.source)).toEqual(TEXT);
		expect(contentOf(resultsDir, attached.Trace.source)).toEqual(ZIP);
	});

	it("T-12: a file that is removed before Allure copies it is a text at the result", async () => {
		const resultsDir = folder();
		const log = textFile(folder());
		const box = new Box("box", { onStepsEnded: () => [log] });
		const remover: TestReporter = { name: "remover", onTestCaseComplete: () => rmSync(log.path) };

		const result = await runBox(box, { reporters: [remover, new AllureReporter({ resultsDir })] });

		expect(result.passed).toBe(true);
		const [one] = allureResults(resultsDir);
		expect(one.attachments).toHaveLength(1);
		expect(one.attachments[0]).toMatchObject({ name: "Log", type: "text/plain" });
		expect(contentOf(resultsDir, one.attachments[0].source).toString()).toBe(
			`This file was removed before the report was written: ${log.path}`
		);
	});

	// Windows has no such permission, and root reads everything
	const canForbid = process.platform !== "win32" && process.getuid?.() !== 0;
	const UNREADABLE = [
		{ what: "may not be read", runs: canForbid, spoil: (file: string) => chmodSync(file, 0o000), code: "EACCES" },
		{
			what: "has become a folder",
			runs: true,
			spoil: (file: string) => {
				rmSync(file);
				mkdirSync(file);
			},
			code: "EISDIR",
		},
	];

	for (const { what, runs, spoil, code } of UNREADABLE) {
		it.runIf(runs)(`T-12: a file that ${what} when Allure copies it is a text at the result`, async () => {
			const [files, resultsDir] = [folder(), folder()];
			const [log, picture] = [textFile(files), pngFile(files)];
			const box = new Box("box", { onStepsEnded: () => [log, picture] });
			const spoiler: TestReporter = { name: "spoiler", onTestCaseComplete: () => spoil(log.path) };

			const result = await runBox(box, { reporters: [spoiler, new AllureReporter({ resultsDir })] });

			expect(messages(result.warnings)).toEqual([]);
			const [one] = allureResults(resultsDir);
			expect(one.attachments.map(({ name, type }) => [name, type])).toEqual([
				["Log", "text/plain"],
				["Screenshot", "image/png"],
			]);
			const text = contentOf(resultsDir, one.attachments[0].source).toString();
			expect(text).toContain(`This file could not be read when the report was written: ${log.path}`);
			expect(text).toContain(code);
			expect(contentOf(resultsDir, one.attachments[1].source)).toEqual(PNG);
		});
	}
});

describe("files of init()", () => {
	it.each([
		false,
		true,
	])("T-12: those of a good init() are a warning of the run, which stays green (failOnWarnings: %s)", async (failOnWarnings) => {
		const log = textFile(folder());
		const box = new Box("box", { onInitEnded: () => [log] });

		const result = await runBox(box, { init: works(box), config: { failOnWarnings } });

		expect(messages(result.warnings)).toEqual([
			`WARN_FILE_NOT_SHOWN Box "box" attached "Log" in stepsEnded(), and no test case shows it: ${log.path}`,
		]);
		expect(result.error).toBeUndefined();
		expect(result.passed).toBe(true);
		expect(result.testCases[0].attachments ?? []).toEqual([]);
		// The end of init() is told once, and its part is closed before the first test case
		expect(box.log).toEqual([
			"box started",
			"works",
			"initEnded failed=false",
			"closeInit",
			"works",
			"stepsEnded failed=false",
			"box stopped",
		]);
	});

	it("T-12: those of a failed init() are at every test case that it breaks, also in Allure", async () => {
		const [log, resultsDir] = [textFile(folder()), folder()];
		const box = new Box("box", { onInitEnded: () => [log] });
		const run = new TestScenario({ name: "s", components: [box] }).init(breaks(box));
		run.addReporter(new AllureReporter({ resultsDir }));

		const result = await run.run([testCase("one", works(box)), testCase("two", works(box))]);

		expect(result.testCases.map(({ status }) => status)).toEqual(["broken", "broken"]);
		expect(result.testCases.map(({ attachments }) => attachments)).toEqual([[log], [log]]);
		expect(result.warnings.map(({ code }) => code)).not.toContain("WARN_FILE_NOT_SHOWN");
		expect(box.log).toContain("initEnded failed=true");
		const reported = allureResults(resultsDir).filter(({ name }) => name === "one" || name === "two");
		expect(reported.map(({ attachments }) => attachments.map(({ name }) => name))).toEqual([["Log"], ["Log"]]);
	});

	it("T-12: a run without a test case names the file of a good init()", async () => {
		const log = textFile(folder());
		const box = new Box("box", { onInitEnded: () => [log] });

		const result = await new TestScenario({ name: "s", components: [box] }).init(works(box)).run([]);

		expect(messages(result.warnings.filter(({ code }) => code === "WARN_FILE_NOT_SHOWN"))).toEqual([
			`WARN_FILE_NOT_SHOWN Box "box" attached "Log" in stepsEnded(), and no test case shows it: ${log.path}`,
		]);
		expect(result.passed).toBe(true);
	});

	it("T-12: a run without a test case names the file of a failed init()", async () => {
		const log = textFile(folder());
		const box = new Box("box", { onInitEnded: () => [log] });

		const result = await new TestScenario({ name: "s", components: [box] }).init(breaks(box)).run([]);

		expect(messages(result.warnings.filter(({ code }) => code === "WARN_FILE_NOT_SHOWN"))).toEqual([
			`WARN_FILE_NOT_SHOWN Box "box" attached "Log" in stepsEnded(), and no test case shows it: ${log.path}`,
		]);
		expect(result.passed).toBe(false);
	});
});

interface WrongFile {
	what: string;
	/** A path that cannot be shown, and what the warning has to say about it */
	wrong: (file: ResultAttachment) => { path: string; reason: (message: string, path: string) => void };
}

const WRONG: WrongFile[] = [
	{
		what: "is missing",
		wrong: (file) => ({
			path: `${file.path}.gone`,
			// The full text is given by the design
			reason: (message, path) =>
				expect(message).toBe(`Box "box" failed in stepsEnded(): its file "Log" is not there: ${path}.`),
		}),
	},
	{
		what: "has no absolute path",
		wrong: (file) => ({
			// The file is there, so only the form of its path is wrong
			path: path.relative(process.cwd(), file.path),
			reason: (message, relative) => {
				expect(message).toMatch(/^Box "box" failed in stepsEnded\(\): /);
				expect(message).toContain('"Log"');
				expect(message).toContain("absolute");
				expect(message).toContain(relative);
			},
		}),
	},
	{
		what: "is a folder",
		wrong: (file) => ({
			path: path.dirname(file.path),
			reason: (message, directory) => {
				expect(message).toMatch(/^Box "box" failed in stepsEnded\(\): /);
				expect(message).toContain('"Log"');
				expect(message).toContain(directory);
			},
		}),
	},
];

describe("a file that cannot be shown", () => {
	it.each(WRONG)("T-12: a file that $what is a warning, and not in the result", async ({ wrong }) => {
		const files = folder();
		const [log, picture] = [textFile(files), pngFile(files)];
		const { path: bad, reason } = wrong(log);
		const box = new Box("box", { onStepsEnded: () => [{ ...log, path: bad }, picture] });

		const result = await runBox(box);

		const [one] = result.testCases;
		expect(one.warnings.map(({ code }) => code)).toEqual(["WARN_MODULE_FAILED"]);
		reason(one.warnings[0].message, bad);
		expect(one.attachments).toEqual([picture]);
		expect(one.passed).toBe(true);
	});

	/** What a module in JavaScript can give */
	const untyped = (value: unknown): ResultAttachment[] => JSON.parse(JSON.stringify(value));

	it("T-12: an entry that is no file costs only itself", async () => {
		const files = folder();
		const [log, picture] = [textFile(files), pngFile(files)];
		const noPath = { name: "Trace", contentType: "application/zip" };
		const box = new Box("box", { onStepsEnded: () => untyped([log, null, noPath, picture]) });

		const result = await runBox(box);

		const [one] = result.testCases;
		expect(one.attachments).toEqual([log, picture]);
		expect(messages(one.warnings)).toEqual([
			'WARN_MODULE_FAILED Box "box" failed in stepsEnded(): a file must be an object with name, contentType, path, not null.',
			'WARN_MODULE_FAILED Box "box" failed in stepsEnded(): its file "Trace" has no text as path.',
		]);
		expect(one.passed).toBe(true);
	});

	it("T-12: one file instead of a list is a clear warning", async () => {
		const box = new Box("box", { onStepsEnded: () => untyped("/run.txt"), onInitEnded: () => untyped({}) });

		const result = await runBox(box, { init: works(box) });

		expect(messages(result.testCases[0].warnings)).toEqual([
			'WARN_MODULE_FAILED Box "box" failed in stepsEnded(): the files must be a list, not "/run.txt".',
		]);
		expect(messages(result.warnings)).toEqual([
			'WARN_MODULE_FAILED Box "box" failed in stepsEnded(): the files must be a list, not {}.',
		]);
		expect(result.passed).toBe(true);
	});

	it("T-12: with failOnWarnings a missing file of testCaseFailed() or stepsEnded() counts", async () => {
		const missing = { name: "Screenshot", contentType: "image/png", path: path.join(folder(), "gone.png") };
		const box = new Box("box", { onStepsEnded: () => [missing] });
		const failing = new Box("box", { onTestCaseFailed: () => [missing] });

		const strict = await runBox(box, { config: { failOnWarnings: true } });
		const broken = await runBox(failing, { build: breaks(failing) });

		expect(strict.testCases[0].passed).toBe(false);
		expect(strict.testCases[0].error?.trim()).toBe(
			`Box "box" failed in stepsEnded(): its file "Screenshot" is not there: ${missing.path}.`
		);
		expect(messages(broken.testCases[0].warnings)).toEqual([
			`WARN_MODULE_FAILED Box "box" failed in testCaseFailed(): its file "Screenshot" is not there: ${missing.path}.`,
		]);
		expect(broken.testCases[0].error).toMatch(/^stuck/);
	});

	it("T-12: a missing file of init() is a warning of the run", async () => {
		const missing = { name: "Log", contentType: "text/plain", path: path.join(folder(), "gone.txt") };
		const box = new Box("box", { onInitEnded: () => [missing] });

		const result = await runBox(box, { init: works(box) });

		expect(messages(result.warnings)).toEqual([
			`WARN_MODULE_FAILED Box "box" failed in stepsEnded(): its file "Log" is not there: ${missing.path}.`,
		]);
		expect(result.passed).toBe(true);
	});
});

describe("closing after init()", () => {
	it("T-12: the first test case waits for it", async () => {
		const log: string[] = [];
		const box = new Box("box", {
			log,
			onCloseInit: async () => {
				await new Promise((done) => setTimeout(done, 100));
				log.push("closed");
			},
		});

		const result = await runBox(box, { init: works(box) });

		expect(result.passed).toBe(true);
		expect(log.slice(1, 6)).toEqual(["works", "initEnded failed=false", "closeInit", "closed", "works"]);
	});

	it("T-12: one that hangs breaks the test cases after stopTimeout, with the name close()", async () => {
		const box = new Box("box", { onCloseInit: never });
		const started = performance.now();

		const result = await runBox(box, { init: works(box), config: { stopTimeout: 500 } });

		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toContain(
			'init() of scenario "s" failed in close() of Box "box": no answer within 500 ms'
		);
		expect(performance.now() - started).toBeLessThan(5000);
	});

	it("T-12: those of two components that hang share the time, and the second one is a warning", async () => {
		const [box, second] = [new Box("box", { onCloseInit: never }), new Box("second", { onCloseInit: never })];
		const run = new TestScenario({ name: "s", components: [box, second], stopTimeout: 1000 }).init(works(box));
		const started = performance.now();

		const result = await run.run(testCase("one", works(box)));

		const elapsed = performance.now() - started;
		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toContain(
			'init() of scenario "s" failed in close() of Box "box": no answer within 1000 ms'
		);
		expect(messages(result.warnings)).toEqual([
			'WARN_MODULE_FAILED Box "second" failed in close(): no answer within 1000 ms.',
		]);
		// At the same time, not one after the other
		expect(elapsed).toBeGreaterThanOrEqual(950);
		expect(elapsed).toBeLessThan(1900);
	});

	it("T-12: it has a limit of its own, whatever stepsEnded() of init() has used", async () => {
		const box = new Box("box", {
			onInitEnded: never,
			onCloseInit: () => new Promise((done) => setTimeout(done, 100)),
		});

		const result = await runBox(box, { init: works(box), config: { stopTimeout: 500 } });

		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toMatch(
			/init\(\) of scenario "s" failed in stepsEnded\(\) of Box "box": no answer within \d+ ms/
		);
		expect(result.warnings).toEqual([]);
	});
});

describe("errors after init()", () => {
	const throws = (text: string) => () => {
		throw new Error(text);
	};

	it("T-12: the first one breaks the test cases, each other one is a warning with its component", async () => {
		const box = new Box("box", { onInitEnded: throws("boom one") });
		const second = new Box("second", { onInitEnded: throws("boom two") });
		const run = new TestScenario({ name: "s", components: [box, second] }).init(works(box));

		const result = await run.run(testCase("one", works(box)));

		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toContain('init() of scenario "s" failed in stepsEnded() of Box "box": boom one');
		expect(messages(result.warnings)).toEqual(['WARN_MODULE_FAILED Box "second" failed in stepsEnded(): boom two.']);
	});

	it("T-12: the error of init() itself comes first", async () => {
		const box = new Box("box", { onInitEnded: throws("no copy") });

		const result = await runBox(box, { init: breaks(box) });

		expect(result.testCases[0].error).toContain("stuck");
		expect(result.testCases[0].error).not.toContain("no copy");
		expect(messages(result.warnings)).toEqual(['WARN_MODULE_FAILED Box "box" failed in stepsEnded(): no copy.']);
	});

	/** A Box that reports errors while it is asked, as from a socket, and answers well */
	const reports = (name: string, inside: { stepsEnded?: string; close?: string }): Box => {
		const report = (text: string | undefined) => {
			if (text) box.report(new Error(text));
			return [];
		};
		const box: Box = new Box(name, {
			onInitEnded: () => report(inside.stepsEnded),
			onCloseInit: () => report(inside.close),
		});
		return box;
	};

	it.each([
		{ inside: { stepsEnded: "socket" }, method: "stepsEnded" },
		{ inside: { close: "socket" }, method: "close" },
	])("T-12: one that a component reports in $method() breaks the test cases", async ({ inside, method }) => {
		const box = reports("box", inside);

		const result = await runBox(box, { init: works(box) });

		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toContain(`init() of scenario "s" failed in ${method}() of Box "box": socket`);
		expect(result.warnings).toEqual([]);
	});

	it("T-12: reported ones after the first are warnings with their component and function", async () => {
		const box = reports("box", { stepsEnded: "one", close: "three" });
		const second = reports("second", { stepsEnded: "two" });
		const run = new TestScenario({ name: "s", components: [box, second] }).init(works(box));

		const result = await run.run(testCase("one", works(box)));

		expect(result.testCases[0].error).toContain('failed in stepsEnded() of Box "box": one');
		expect(messages(result.warnings)).toEqual([
			'WARN_MODULE_FAILED Box "second" failed in stepsEnded(): two.',
			'WARN_MODULE_FAILED Box "box" failed in close(): three.',
		]);
	});

	it("T-12: a reported one is a warning when init() itself has failed", async () => {
		const box = reports("box", { stepsEnded: "socket" });
		const init: Build = (test) => {
			test.use(box).run("breaks", () => {
				box.report(new Error("handler"));
				throw new Error("stuck");
			});
		};

		const result = await runBox(box, { init });

		expect(result.testCases[0].error).toContain("stuck");
		expect(messages(result.warnings)).toEqual(['WARN_MODULE_FAILED Box "box" failed in stepsEnded(): socket.']);
	});

	it("T-12: one that is reported and thrown is told once", async () => {
		const box: Box = new Box("box", {
			onInitEnded: () => {
				const error = new Error("socket");
				box.report(error);
				throw error;
			},
		});

		const result = await runBox(box, { init: works(box) });

		expect(result.testCases[0].error).toContain('failed in stepsEnded() of Box "box": socket');
		expect(result.warnings).toEqual([]);
	});
});

describe("limits of a test case", () => {
	it("T-12: all that hang share half of stopTimeout, and the failure of the test stays first", async () => {
		const box = new Box("box", { onTestCaseFailed: never, onStepsEnded: never });
		const started = performance.now();

		const result = await runBox(box, { build: breaks(box), config: { stopTimeout: 2000 } });

		const elapsed = performance.now() - started;
		const [one] = result.testCases;
		expect(one.error).toMatch(/^stuck/);
		expect(one.warnings).toHaveLength(2);
		const [failed, ended] = messages(one.warnings);
		expect(failed).toMatch(/^WARN_MODULE_FAILED Box "box" failed in testCaseFailed\(\): no answer within \d+ ms\.$/);
		expect(ended).toMatch(/^WARN_MODULE_FAILED Box "box" failed in stepsEnded\(\): no answer within \d+ ms\.$/);
		// Half of 2000 for both together: with a limit for each one it would be 2000
		expect(elapsed).toBeGreaterThanOrEqual(950);
		expect(elapsed).toBeLessThan(1900);
	});

	it("T-12: the end of init() has one stopTimeout for all components", async () => {
		const [box, second] = [new Box("box", { onInitEnded: never }), new Box("second", { onInitEnded: never })];
		const run = new TestScenario({ name: "s", components: [box, second], stopTimeout: 1000 }).init(works(box));
		const started = performance.now();

		const result = await run.run(testCase("one", works(box)));

		const elapsed = performance.now() - started;
		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toMatch(
			/init\(\) of scenario "s" failed in stepsEnded\(\) of Box "box": no answer within \d+ ms/
		);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0].message).toMatch(/^Box "second" failed in stepsEnded\(\): no answer within \d+ ms\.$/);
		expect(elapsed).toBeGreaterThanOrEqual(950);
		expect(elapsed).toBeLessThan(1900);
	});

	it("T-12: a component that hangs after init() does not cost another one its file", async () => {
		const log = textFile(folder());
		const box = new Box("box", { onInitEnded: never });
		const second = new Box("second", {
			onInitEnded: () => new Promise((done) => setTimeout(() => done([log]), 30)),
		});
		const run = new TestScenario({ name: "s", components: [box, second], stopTimeout: 500 }).init(works(box));

		const result = await run.run(testCase("one", works(box)));

		expect(result.testCases[0].error).toContain('failed in stepsEnded() of Box "box": no answer within 500 ms');
		expect(result.testCases[0].attachments).toEqual([log]);
		expect(result.warnings).toEqual([]);
	});

	it("T-12: after a cancel nobody is asked", async () => {
		const box = new Box("box");
		const session = scenario({ name: "s", components: [box] }).session();
		await session.start();
		await session.runTestCase(testCase("fails", breaks(box)));
		expect(box.log).toEqual(["box started", "breaks", "testCaseFailed", "stepsEnded failed=true"]);
		box.log.splice(0);

		const cancelled = await session.runTestCase(
			testCase("cancelled", (test) => {
				test.use(box).run("waits", () => {
					session.cancel();
					return never();
				});
			})
		);
		await session.stop();

		expect(cancelled.passed).toBe(false);
		expect(box.log).toEqual(["waits", "box stopped"]);
	});
});

describe("a failure that no step has", () => {
	it("T-12: one outside of the steps is told before the end of the steps", async () => {
		const box = new Box("box");
		const build: Build = (test) => {
			test.use(box).run("works", () => box.report(new Error("handler")));
		};

		const result = await runBox(box, { build });

		expect(result.testCases[0].error).toContain("handler");
		expect(box.log).toEqual(["box started", "works", "testCaseFailed", "stepsEnded failed=true", "box stopped"]);
	});

	it("T-12: one outside of the steps is told before after(), once", async () => {
		const box = new Box("box");
		const run = new TestScenario({ name: "s", components: [box] });

		const result = await run.run(
			testCase("one", (test) => {
				test.use(box).run("reports", () => box.report(new Error("handler")));
				test.use(box).run("works");
			}).after((test) => {
				test.use(box).run("cleans up", () => box.report(new Error("again")));
			})
		);

		expect(result.testCases[0].error).toContain("handler");
		expect(result.testCases[0].error).toContain("again");
		expect(box.log.slice(1, -1)).toEqual(["reports", "works", "testCaseFailed", "cleans up", "stepsEnded failed=true"]);
	});

	it.each([
		{ what: "in after()", at: "cleans up", log: ["cleans up", "testCaseFailed", "stepsEnded failed=true"] },
		{ what: "in stepsEnded()", at: "stepsEnded", log: ["cleans up", "stepsEnded failed=false", "testCaseFailed"] },
	])("T-12: one that is only found $what is told there", async ({ at, log }) => {
		const report = (place: string) => {
			if (place === at) box.report(new Error("late"));
			return [];
		};
		const box: Box = new Box("box", { onStepsEnded: () => report("stepsEnded") });
		const run = new TestScenario({ name: "s", components: [box] });

		const result = await run.run(
			testCase("one", works(box)).after((test) => {
				test.use(box).run("cleans up", () => void report("cleans up"));
			})
		);

		expect(result.testCases[0].error).toContain("late");
		expect(box.log.slice(2, -1)).toEqual(log);
	});

	it("T-12: one that a component reports in testCaseFailed() is not lost", async () => {
		const box: Box = new Box("box", {
			onTestCaseFailed: () => {
				box.report(new Error("socket"));
				return [];
			},
		});
		const build: Build = (test) => {
			test.use(box).on("news");
		};

		const failing = await runBox(box, { build: breaks(box) });
		const warned = await runBox(box, { build, config: { failOnWarnings: true } });

		expect(failing.testCases[0].error).toMatch(/^stuck/);
		expect(failing.testCases[0].error).toContain("socket");
		expect(warned.testCases[0].error).toContain("socket");
	});

	it("T-12: one outside of the steps of init() is told too", async () => {
		const box = new Box("box");
		const init: Build = (test) => {
			test.use(box).run("works", () => box.report(new Error("handler")));
		};

		const result = await runBox(box, { init });

		expect(result.testCases[0].error).toContain("handler");
		expect(box.log).toContain("initEnded failed=true");
	});

	it("T-12: a warning with failOnWarnings is told when it is found", async () => {
		const picture = pngFile(folder());
		const box = new Box("box", { onTestCaseFailed: () => [picture] });
		const build: Build = (test) => {
			test.use(box).on("news");
		};

		const result = await runBox(box, { build, config: { failOnWarnings: true } });

		expect(result.testCases[0].failure?.code).toBe("WARN_UNUSED_HOOK");
		expect(result.testCases[0].attachments).toEqual([picture]);
		expect(box.log).toEqual(["box started", "stepsEnded failed=false", "testCaseFailed", "box stopped"]);
	});
});

describe("a component that did not start", () => {
	it("T-12: is not asked when its start fails, the others are", async () => {
		const box = new Box("box");
		const late = new Box("late", {
			onStart: () => {
				throw new Error("no port");
			},
		});
		const build: Build = (test) => {
			test.use(late).run("works");
			test.use(box).run("works");
		};

		const result = await runBox(box, { build });

		expect(result.testCases[0].error).toContain("no port");
		expect(late.log).toEqual(["late stopped"]);
		expect(box.log).toEqual(["box started", "testCaseFailed", "stepsEnded failed=true", "box stopped"]);
	});

	it("T-12: is not asked when the declaration fails before its start", async () => {
		const [box, late] = [new Box("box"), new Box("late")];
		const build: Build = (test) => {
			test.use(late).run("works");
			throw new Error("bad declaration");
		};

		const result = await runBox(box, { build });

		expect(result.testCases[0].error).toContain("bad declaration");
		expect(late.log).toEqual([]);
		expect(box.log).toEqual(["box started", "testCaseFailed", "stepsEnded failed=true", "box stopped"]);
	});
});

describe("an ending that a proxy hears of before its client", () => {
	const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
	const slow = async (): Promise<ResultAttachment[]> => {
		await sleep(300);
		return [];
	};

	/** A backend that breaks its connection, behind a proxy that passes this on to the client only after `hold` ms */
	async function newBackend(options: BoxOptions = {}) {
		const protocol = new MemoryProtocol();
		const [backendAddress, address] = [await newAddress(), await newAddress()];
		const server = await protocol.createServer({ listenAddress: backendAddress });
		let connection: IAsyncClientAdapter | undefined;
		server.onConnection((accepted) => {
			connection = accepted;
		});
		const proxy = newServer("proxy", address, { protocol, targetAddress: backendAddress });
		const client = newClient("cli", address, { protocol });
		const box = new Box("box", options);

		const reset = async () => {
			await sleep(30);
			await connection?.send({ type: "pong", payload: { n: 1 } });
			await connection?.close({ code: 1, error: new Error("reset by the backend") });
			await sleep(20);
		};
		const resets =
			({ hold, expected = false }: { hold: number; expected?: boolean }): Build =>
			(test) => {
				if (expected)
					test
						.use(client)
						.onDisconnect()
						.assert(() => box.log.push("client saw it") > 0);
				// The end of the connection waits behind this event
				test.use(proxy).onEvent("pong").delay(hold);
				test.use(client).connect();
				test.use(box).run("resets", reset);
			};
		return { address, protocol, proxy, client, box, reset, resets, config: { components: [box, proxy, client] } };
	}

	const told = (box: Box) => box.log.filter((entry) => entry.startsWith("testCaseFailed") || entry.includes("failed="));

	it("T-12: waitDisconnect() in after() expects it: nobody hears of a failure", async () => {
		const { box, client, resets, config } = await newBackend();
		const run = new TestScenario({ name: "s", ...config });

		const result = await run.run(
			testCase("one", resets({ hold: 150 })).after((test) => {
				test.use(client).waitDisconnect().timeout(1000);
			})
		);

		expect(result.testCases[0].error).toBeUndefined();
		expect(told(box)).toEqual(["stepsEnded failed=false"]);
	});

	it("T-12: onDisconnect() expects it during after(): nobody hears of a failure", async () => {
		const { box, resets, config } = await newBackend();
		const run = new TestScenario({ name: "s", ...config });

		const result = await run.run(
			testCase("one", resets({ hold: 150, expected: true })).after((test) => {
				test.use(box).run("cleans up", () => sleep(300));
			})
		);

		expect(result.testCases[0].error).toBeUndefined();
		expect(box.log).toContain("client saw it");
		expect(told(box)).toEqual(["stepsEnded failed=false"]);
	});

	it("T-12: onDisconnect() expects it during stepsEnded(): nobody hears of a failure", async () => {
		const { box, resets, config } = await newBackend({ onStepsEnded: slow });

		const result = await runBox(box, { build: resets({ hold: 1150, expected: true }), config });

		expect(result.testCases[0].error).toBeUndefined();
		expect(box.log).toContain("client saw it");
		expect(told(box)).toEqual(["stepsEnded failed=false"]);
	});

	it("T-12: once it is told, the test case has failed, also when the client expects it a little later", async () => {
		const { box, resets, config } = await newBackend({ onTestCaseFailed: slow });

		const result = await runBox(box, { build: resets({ hold: 1150, expected: true }), config });

		expect(result.testCases[0].error).toContain("reset by the backend");
		expect(box.log.indexOf("client saw it")).toBeGreaterThan(box.log.indexOf("testCaseFailed"));
		expect(told(box)).toEqual(["stepsEnded failed=false", "testCaseFailed"]);
	});

	it.each([
		{ what: "before after(), when the client has seen it", hold: 0, log: ["testCaseFailed", "stepsEnded failed=true"] },
		{ what: "at the end, when it has not", hold: 1500, log: ["stepsEnded failed=false", "testCaseFailed"] },
	])("T-12: one that nobody expects is told once: $what", async ({ hold, log }) => {
		const { box, resets, config } = await newBackend();
		const run = new TestScenario({ name: "s", ...config });

		const result = await run.run(
			testCase("one", resets({ hold })).after((test) => {
				test.use(box).run("cleans up");
			})
		);

		expect(result.testCases[0].error).toContain("reset by the backend");
		expect(told(box)).toEqual(log);
	});

	it("T-12: without a client in the test nobody can expect it, so it is told before after()", async () => {
		const { address, box, protocol, proxy, reset } = await newBackend();
		const run = new TestScenario({ name: "s", components: [box, proxy] });

		const result = await run.run(
			testCase("one", (test) => {
				test.use(proxy).onEvent("pong").delay(0);
				test.use(box).run("connects", async () => void (await protocol.createClient({ targetAddress: address })));
				test.use(box).run("resets", reset);
			}).after((test) => {
				test.use(box).run("cleans up");
			})
		);

		expect(result.testCases[0].error).toContain("reset by the backend");
		expect(box.log.slice(1, -1)).toEqual([
			"connects",
			"resets",
			"testCaseFailed",
			"cleans up",
			"stepsEnded failed=true",
		]);
	});

	it("T-12: onDisconnect() of init() expects it during stepsEnded(): init() has not failed", async () => {
		const { box, resets, config } = await newBackend({ onInitEnded: slow });

		const result = await runBox(box, { init: resets({ hold: 150, expected: true }), config });

		expect(result.testCases[0].error).toBeUndefined();
		expect(messages(result.warnings)).toEqual([]);
		expect(told(box)).toEqual(["initEnded failed=false", "stepsEnded failed=false"]);
	});

	it("T-12: onDisconnect() of init() expects one that comes during stepsEnded() of init()", async () => {
		const { box, client, proxy, reset, config } = await newBackend({
			onInitEnded: async () => {
				await reset();
				return [];
			},
			onCloseInit: () => sleep(300),
		});
		const init: Build = (test) => {
			test.use(client).onDisconnect();
			test.use(proxy).onEvent("pong").delay(150);
			test.use(client).connect();
		};

		const result = await runBox(box, { init, config });

		expect(result.testCases[0].error).toBeUndefined();
		expect(messages(result.warnings)).toEqual([]);
	});

	it.each([
		{ what: "the client has seen it", hold: 0, log: "initEnded failed=true" },
		{ what: "it has not", hold: 500, log: "initEnded failed=false" },
	])("T-12: one that nobody expects breaks init(), when $what", async ({ hold, log }) => {
		const { box, resets, config } = await newBackend();

		const result = await runBox(box, { init: resets({ hold }), config });

		expect(result.testCases[0].status).toBe("broken");
		expect(result.testCases[0].error).toContain('init() of scenario "s" failed in a handler: reset by the backend');
		expect(messages(result.warnings)).toEqual([]);
		expect(told(box)).toEqual([log]);
	});

	it("T-12: an error of close() is a warning when such an ending has broken init()", async () => {
		const { box, resets, config } = await newBackend({
			onCloseInit: () => {
				throw new Error("locked");
			},
		});

		const result = await runBox(box, { init: resets({ hold: 500 }), config });

		expect(result.testCases[0].error).toContain("reset by the backend");
		expect(messages(result.warnings)).toEqual(['WARN_MODULE_FAILED Box "box" failed in close(): locked.']);
	});
});

describe("the end of init()", () => {
	it("T-12: after a cancel nobody is asked", async () => {
		const box = new Box("box");
		const run = new TestScenario({ name: "s", components: [box] });
		const session = run.init((test) => test.use(box).run("waits", () => session.cancel())).session();

		await session.start().catch(() => {});
		await session.stop();

		expect(box.log).toEqual(["box started", "waits", "box stopped"]);
	});

	it("T-12: with the stopTimeout 0 there is no limit", async () => {
		const slow = () => new Promise<ResultAttachment[]>((done) => setTimeout(() => done([]), 50));
		const box = new Box("box", { onInitEnded: slow, onCloseInit: slow, onStepsEnded: slow });

		const result = await runBox(box, { init: works(box), config: { stopTimeout: 0 } });

		expect(result.passed).toBe(true);
		expect(result.warnings).toEqual([]);
		expect(result.testCases[0].warnings).toEqual([]);
	});
});

describe("files with Vitest", { timeout: 120_000 }, () => {
	/** As a part of the output: the folder and the name, however Vitest writes the start of the path */
	const printed = (dir: string, file: string) => `${path.basename(dir)}/${file}`;

	const env = (dir: string) => ({ FILES_DIR: dir });

	it.each([
		"default",
		"@testurio/vitest/reporter",
	])("T-12: the output names the files of a failed test, with the reporter %s", async (reporter) => {
		const dir = path.join(TEMP, randomUUID());

		const run = await runVitest(["reports/files", "-t", "Files"], { reporter, env: env(dir) });

		expect(run.named("failed"), run.output).toEqual(["Files > Fails"]);
		const output = run.output.replaceAll("\\", "/");
		expect(output).toContain("Screenshot");
		expect(output).toContain(printed(dir, "screen.png"));
		// Of the two log files that of the test that fails
		expect(output).toMatch(new RegExp(`${path.basename(dir)}/run-[12]\\.txt`));
		rmSync(dir, { recursive: true, force: true });
	});

	/** Names of the attachments by the name of the test */
	const attached = (resultsDir: string) =>
		Object.fromEntries(
			allureResults(resultsDir).map(({ name, attachments }) => [
				name,
				attachments.map((file) => `${file.name} ${file.type} ${path.extname(file.source)}`).sort(),
			])
		);

	const withAllure = async (args: string[]): Promise<{ run: ReportedRun; files: ReturnType<typeof attached> }> => {
		const [dir, resultsDir] = [path.join(TEMP, randomUUID()), path.join(TEMP, randomUUID())];
		const run = await runReported(args, { env: { ...env(dir), ALLURE_DIR: resultsDir } });
		const files = attached(resultsDir);
		for (const one of [dir, resultsDir]) rmSync(one, { recursive: true, force: true });
		return { run, files };
	};

	it("T-12: Allure behind the reporter of testurio gets the files of each test", async () => {
		const { run, files } = await withAllure(["reports/files", "-t", "Files"]);

		expect(run.named("failed"), run.output).toEqual(["Files > Fails"]);
		expect(files).toEqual({
			Passes: ["Log text/plain .txt"],
			Fails: ["Log text/plain .txt", "Screenshot image/png .png"],
		});
	});

	it("T-12: a test of a flow that runs an earlier one has the files of both", async () => {
		const { run, files } = await withAllure(["reports/files", "-t", "Flow > Checkout > Pay"]);

		expect(run.named("passed"), run.output).toEqual(["Flow > Checkout > Pay"]);
		expect(files).toEqual({ "Checkout > Pay": ["Log text/plain .txt", "Log text/plain .txt"] });
	});
});
