/**
 * The files that a run with the Allure reporter leaves.
 */

import * as fs from "node:fs";
import { createServer, type Server as NetServer } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { AllureReporter, type AllureReporterOptions } from "@testurio/reporter-allure";
import {
	Client,
	DataSource,
	HttpProtocol,
	Server,
	scenario,
	stopKept,
	type TestCaseBuilder,
	type TestResult,
	testCase,
} from "testurio";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectCleanEnd } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { Probe, type ProbeOptions } from "../helpers/probe-component";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

interface ReportedStep {
	name: string;
	status: string;
	attachments: Array<{ name: string; source: string; type: string }>;
}

interface Reported {
	uuid: string;
	historyId: string;
	name: string;
	status: string;
	description?: string;
	statusDetails: { message?: string };
	steps: ReportedStep[];
}

const localhost = (port: number) => ({ host: "127.0.0.1", port });

let folder: string;
beforeEach(() => {
	folder = fs.mkdtempSync(path.join(os.tmpdir(), "allure-contract-"));
});
afterEach(() => {
	fs.rmSync(folder, { recursive: true, force: true });
});

const allure = (options?: AllureReporterOptions) => new AllureReporter({ resultsDir: folder, ...options });

function reported(): Reported[] {
	return fs
		.readdirSync(folder)
		.filter((name) => name.endsWith("-result.json"))
		.map((name): Reported => JSON.parse(fs.readFileSync(path.join(folder, name), "utf-8")))
		.sort((a, b) => a.name.localeCompare(b.name));
}

interface Container {
	children: string[];
	afters: Array<{ name: string; status: string; statusDetails: { message: string } }>;
}

function containers(): Container[] {
	const names = fs.readdirSync(folder).filter((name) => name.endsWith("-container.json"));
	return names.map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), "utf-8")));
}

const statuses = () => Object.fromEntries(reported().map(({ name, status }) => [name, status]));

/** Holds a port until the end of `use` */
async function withTakenPort<T>(use: (port: number) => Promise<T>): Promise<T> {
	const blocker: NetServer = createServer();
	const port = await getFreePort();
	await new Promise<void>((resolve) => blocker.listen(port, "127.0.0.1", resolve));
	try {
		return await use(port);
	} finally {
		await new Promise((resolve) => blocker.close(resolve));
	}
}

describe("Allure files of a run", () => {
	it("T-RPT-08: failed for a check, broken for everything else", async () => {
		const probe = new Probe("p");
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		const nobody = new Client("api", {
			protocol: new HttpProtocol(),
			targetAddress: localhost(await getFreePort()),
		});
		const never = new Promise(() => {});
		await scenario({ name: "s", components: [probe, store, nobody], timeout: 300 })
			.addReporter(allure())
			.run([
				testCase("1 check", (test) => {
					test
						.use(store)
						.exec("read", async () => 1)
						.assert("is two", (value) => value === 2);
				}),
				testCase("2 thrown", (test) => {
					test.use(probe).run("work", () => {
						throw new Error("Expected an assertion library");
					});
				}),
				testCase("3 refused", (test) => {
					test.use(nobody).request("getUser", { method: "GET", path: "/" });
					test.use(nobody).onResponse("getUser");
				}),
				testCase("4 timeout", (test) => test.use(probe).run("hang", () => never)),
				testCase("5 passed", (test) => test.use(probe).run("work")),
			]);

		expect(statuses()).toEqual({
			"1 check": "failed",
			"2 thrown": "broken",
			"3 refused": "broken",
			"4 timeout": "broken",
			"5 passed": "passed",
		});
		expectCleanEnd(probe, store, nobody);
	});

	it("T-RPT-09: every attachment is written once and belongs to its step", async () => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		const result = await scenario({ name: "s", components: [store] })
			.addReporter(allure({ includePayloads: true }))
			.run(
				testCase("t", (test) => {
					test.use(store).exec("first", async () => ({ rows: [1n] }));
					test.use(store).exec("second", async () => "text");
				})
			);
		expect(result.passed, result.error).toBe(true);

		const attachments = reported()[0].steps.flatMap((step) => step.attachments);
		const files = fs.readdirSync(folder).filter((name) => name.includes("-attachment."));
		expect(files).toHaveLength(4);
		expect(attachments.map(({ source }) => source).sort()).toEqual(files.sort());
		expect(attachments.map(({ name, type }) => [name, type])).toEqual([
			["request", "text/plain"],
			["response", "application/json"],
			["request", "text/plain"],
			["response", "text/plain"],
		]);
		const contents = attachments.map(({ source }) => fs.readFileSync(path.join(folder, source), "utf-8"));
		expect(JSON.parse(contents[1])).toEqual({ rows: ["1n"] });
		expect(contents[3]).toBe("text");
	});

	it("T-RPT-12: parallel test cases, skipped steps and warnings", async () => {
		const probe = new Probe("p");
		const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
		const build = (name: string, fails: boolean) =>
			testCase(
				name,
				(test) => {
					const steps = test.use(probe);
					steps.run(`${name} 1`, pause);
					steps.run(`${name} 2`, async () => {
						await pause();
						if (fails) throw new Error("no");
					});
					steps.run(`${name} 3`, pause);
					if (!fails) steps.on("never");
				},
				{ description: `About ${name}` }
			);
		const result = await scenario({ name: "s", components: [probe] })
			.addReporter(allure())
			.run(build("a", false), build("b", true));

		const [a, b] = reported();
		expect(a.steps.slice(0, 3).map(({ name, status }) => [name, status])).toEqual([
			["Step 1: run - a 1", "passed"],
			["Step 2: run - a 2", "passed"],
			["Step 3: run - a 3", "passed"],
		]);
		expect(b.steps.map(({ name, status }) => [name, status])).toEqual([
			["Step 1: run - b 1", "passed"],
			["Step 2: run - b 2", "broken"],
			["Step 3: run - b 3", "skipped"],
		]);
		const [warning] = result.testCases[0].warnings;
		expect(warning.message).toBeTruthy();
		expect(a.status).toBe("passed");
		expect(a.description).toBe(`About a\n\nWarnings:\n\n- ${warning.message}`);
		expect(b.description).toBe("About b");
	});

	it("T-RPT-14: a failed start gives a broken result for each test case", async () => {
		await withTakenPort(async (port) => {
			const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: localhost(port) });
			await scenario({ name: "s", components: [server] })
				.addReporter(allure())
				.run(...["a", "b", "c"].map((name) => testCase(name, (test) => test.use(new Probe("p")).run("work"))));
		});

		expect(statuses()).toEqual({ a: "broken", b: "broken", c: "broken" });
		for (const { statusDetails } of reported()) expect(statusDetails.message).toContain('Server "mock"');
	});

	describe("T-RPT-15: a folder that cannot be used only gives warnings", () => {
		const run = async (resultsDir: string) => {
			const probe = new Probe("p");
			const result = await scenario({ name: "s", components: [probe] })
				.addReporter(new AllureReporter({ resultsDir }))
				.run(testCase("t", (test) => test.use(probe).run("work")));
			expectCleanEnd(probe);
			return result;
		};
		const expectWarnings = (result: TestResult, resultsDir: string) => {
			expect(result.passed, result.error).toBe(true);
			expect(result.testCases.map(({ status }) => status)).not.toContain("broken");
			expect(result.warnings.map(({ code }) => code)).toEqual(["WARN_REPORTER_FAILED", "WARN_REPORTER_FAILED"]);
			for (const { message } of result.warnings) expect(message).toContain(resultsDir);
		};

		it("a file", async () => {
			const file = path.join(folder, "file");
			fs.writeFileSync(file, "x");
			expectWarnings(await run(file), file);
			expect(fs.readFileSync(file, "utf-8")).toBe("x");
		});

		it("no permission", async () => {
			const locked = path.join(folder, "locked");
			fs.mkdirSync(locked, { mode: 0o500 });
			expectWarnings(await run(locked), locked);
		});

		it("deleted during the run, and made again for the next one", async () => {
			const lost = path.join(folder, "lost");
			const reporter = new AllureReporter({ resultsDir: lost });
			const probe = new Probe("p");
			const twice = scenario({ name: "s", components: [probe] }).addReporter(reporter);
			const first = testCase("written", (test) => test.use(probe).run("work"));
			const deleting = testCase("t", (test) => {
				test.use(probe).run("work", () => fs.rmSync(lost, { recursive: true }));
			});
			const result = await twice.run([first, deleting]);
			expectWarnings(result, lost);
			expect((await twice.run(first)).warnings).toEqual([]);
			expect(fs.readdirSync(lost)).toHaveLength(2);
		});
	});

	it("shows a failing stop() in the tear down and as a broken result", async () => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		const result = await scenario({ name: "s", components: [store] })
			.addReporter(allure())
			.stop((test) => {
				test.use(store).exec("remove the users", async () => {
					throw new Error("table is locked");
				});
			})
			.run(testCase("passes", (test) => test.use(store).exec("read", async () => 1)));

		expect(result.passed).toBe(false);
		expect(statuses()).toEqual({ passes: "passed", s: "broken" });
		expect(reported().find(({ name }) => name === "s")?.statusDetails.message).toContain("table is locked");
		const [container] = containers();
		expect(container.children.toSorted()).toEqual(
			reported()
				.map(({ uuid }) => uuid)
				.sort()
		);
		expect(container.afters).toHaveLength(1);
		expect(container.afters[0]).toMatchObject({ name: "stop()", status: "broken" });
		expect(container.afters[0].statusDetails.message).toContain("table is locked");
	});

	it("has no tear down for an error of init(), which is in every test case", async () => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		await scenario({ name: "s", components: [store] })
			.addReporter(allure())
			.init((test) => {
				test.use(store).exec("add the users", async () => {
					throw new Error("no such table");
				});
			})
			.run(testCase("does not run", () => {}));

		expect(statuses()).toEqual({ "does not run": "broken" });
		expect(containers()[0].afters).toEqual([]);
	});

	it("has a broken result for a run that failed without a test case, and nothing for a good one", async () => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		const failing = scenario({ name: "Without tests", components: [store] })
			.addReporter(allure())
			.init((test) => {
				test.use(store).exec("add the users", async () => {
					throw new Error("no such table, password=s3cret");
				});
			});
		expect((await failing.run([])).passed).toBe(false);

		expect(statuses()).toEqual({ "Without tests": "broken" });
		const [result] = reported();
		expect(result.statusDetails?.message).toContain("no such table");
		expect(JSON.stringify(result)).not.toContain("s3cret");
		expect(containers()[0].children).toEqual([result.uuid]);

		expect((await scenario({ name: "Empty" }).addReporter(allure()).run([])).passed).toBe(true);
		expect(statuses()).toEqual({ "Without tests": "broken" });
	});

	describe("a red result for each cause of a red run", () => {
		const busy = (options: ProbeOptions = {}) =>
			new Probe("p", {
				...options,
				onStop: () => {
					throw new Error("still in use, password=s3cret");
				},
			});
		const works = (probe: Probe, name = "works") => testCase(name, (test) => test.use(probe).run("work"));
		const breaks = (test: TestCaseBuilder, probe: Probe) =>
			test.use(probe).run("break", () => {
				throw new Error("no answer");
			});
		const messages = () => reported().map(({ name, statusDetails }) => [name, statusDetails.message?.split("\n")[0]]);

		it("the stop of a component, once and with an equal id in the next run", async () => {
			const ids = [];
			for (let index = 0; index < 2; index++) {
				const probe = busy();
				const result = await scenario({ name: "Users", components: [probe] })
					.addReporter(allure())
					.run(works(probe, "one"), works(probe, "two"));
				expect(result.passed).toBe(false);
				expect(statuses()).toEqual({ one: "passed", two: "passed", Users: "broken" });
				expect(reported()).toHaveLength(3);
				ids.push(reported().map(({ historyId }) => historyId));
				expect(JSON.stringify(reported())).toContain("still in use, password=***");
				expect(JSON.stringify(reported())).not.toContain("s3cret");
				for (const file of fs.readdirSync(folder)) fs.rmSync(path.join(folder, file));
			}
			expect(ids[1]).toEqual(ids[0]);
			expect(new Set(ids[0]).size).toBe(3);
		});

		it("the stop of a component beside a kept one", async () => {
			const kept = new Probe("kept", { lifetime: "run" });
			const probe = busy();
			await scenario({ name: "s", components: [kept, probe] })
				.addReporter(allure())
				.run(works(kept));
			expect(statuses()).toEqual({ works: "passed", s: "broken" });
			await stopKept();
		});

		it("a test case and the stop: each its own", async () => {
			const probe = busy();
			await scenario({ name: "s", components: [probe] })
				.addReporter(allure())
				.run(testCase("breaks", (test) => breaks(test, probe)));
			expect(messages()).toEqual([
				["breaks", "no answer"],
				["s", expect.stringContaining("still in use")],
			]);
		});

		it("init(), or a component that does not start: only the test cases", async () => {
			const probe = new Probe("p");
			await scenario({ name: "s", components: [probe] })
				.addReporter(allure())
				.init((test) => breaks(test, probe))
				.run(works(probe, "one"), works(probe, "two"));
			expect(statuses()).toEqual({ one: "broken", two: "broken" });
		});

		it("init() and the stop: the result of the run has only the stop", async () => {
			const probe = busy();
			await scenario({ name: "s", components: [probe] })
				.addReporter(allure())
				.init((test) => breaks(test, probe))
				.run(works(probe));
			expect(statuses()).toEqual({ works: "broken", s: "broken" });
			const message = reported().find(({ name }) => name === "s")?.statusDetails.message;
			expect(message).toContain("still in use");
			expect(message).not.toContain("no answer");
		});

		it("warnings with failOnWarnings, of the scenario and of a test case", async () => {
			const probe = new Probe("p");
			const strict = { components: [probe], failOnWarnings: true };
			await scenario({ name: "twice", ...strict })
				.addReporter(allure())
				.run(works(probe), works(probe));
			expect(reported().map(({ name, status }) => [name, status])).toEqual([
				["twice", "broken"],
				["works", "passed"],
				["works", "passed"],
			]);

			for (const file of fs.readdirSync(folder)) fs.rmSync(path.join(folder, file));
			const unused = testCase("unused", (test) => {
				test.use(probe).run("work");
				test.use(probe).on("never");
			});
			await scenario({ name: "s", ...strict })
				.addReporter(allure())
				.run(unused);
			expect(reported().map(({ name }) => name)).toEqual(["unused"]);
			expect(statuses().unused).not.toBe("passed");
		});

		it("before() and after()", async () => {
			const probe = new Probe("p");
			await scenario({ name: "s", components: [probe] })
				.addReporter(allure())
				.run([
					works(probe, "before").before((test) => breaks(test, probe)),
					works(probe, "after").after((test) => breaks(test, probe)),
				]);
			expect(statuses()).toEqual({ before: "broken", after: "broken" });
		});
	});
});
