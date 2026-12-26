/**
 * Types of @testurio/vitest. `pnpm typecheck` is the test: the wrong calls are never made.
 */

import {
	type ScenarioTest,
	type ScenarioTestConfig,
	type ScenarioTestsOptions,
	scenarioTest,
	scenarioTests,
	type TestCaseList,
} from "@testurio/vitest";
import TesturioReporter, { type TesturioReporterOptions } from "@testurio/vitest/reporter";
import {
	type Address,
	AsyncClient,
	Client,
	HttpProtocol,
	type ScenarioRef,
	Server,
	SilentReporter,
	scenario,
	type TestCase,
	type TestCaseBuilder,
	type TestReporter,
	testCase,
} from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { defineConfig } from "vitest/config";
import { MemoryProtocol } from "../helpers/memory-protocol";

interface UserApi {
	getUser: {
		request: { method: "GET"; path: "/users/{id}" };
		response: { code: 200; body: { id: number; name: string } };
	};
}

const address: Address = { host: "localhost", port: 0 };
const api = new Client("api", { protocol: new HttpProtocol<UserApi>(), targetAddress: address });
const backend = new Server("backend", { protocol: new HttpProtocol<UserApi>(), listenAddress: address });
const components = [api, backend];

const users = scenario({ name: "Users", components });
const one = testCase("one", () => {});
const two = testCase("two", () => {});

/** Compiled, never called */
const unused = (_call: () => unknown) => {};
const using = (_call: (test: ScenarioTest) => unknown) => {};

describe("types of scenarioTest()", () => {
	it("T-56: takes the options of a scenario and its own", () => {
		const configs: ScenarioTestConfig[] = [
			{ components },
			{ components, name: "Users", concurrent: true, timeout: 1000, stopTimeout: 1000, failOnWarnings: true },
			{ components, init: (test) => test.use(api), stop: () => {} },
			{},
			// @ts-expect-error - misspelled
			{ component: components },
			// @ts-expect-error - not a component
			{ components: ["api"] },
			// @ts-expect-error - one component is no list
			{ components: api },
			// @ts-expect-error - true or false
			{ components, concurrent: "yes" },
			// @ts-expect-error - is an option of test.describe()
			{ components, stopOnFailure: true },
			// @ts-expect-error - use describe.concurrent()
			{ components, parallel: true },
			// @ts-expect-error - milliseconds
			{ components, timeout: "1s" },
			// @ts-expect-error - declares steps and is not async
			{ components, init: async () => {} },
			// @ts-expect-error - declares steps and is not async
			{ components, stop: async () => {} },
		];
		// @ts-expect-error - needs a config
		unused(() => scenarioTest());
		expect(configs.length).toBeGreaterThan(0);
	});

	it("T-56: knows the operations of the components in a test case", () => {
		using((test) => {
			test("typed", (t) => {
				expectTypeOf(t).toEqualTypeOf<TestCaseBuilder>();
				t.use(api).request("getUser", { method: "GET", path: "/users/1" });
				// @ts-expect-error - no such operation
				t.use(api).request("getUsers", { method: "GET", path: "/users/1" });
				// @ts-expect-error - no such method
				t.use(api).request("getUser", { method: "POST", path: "/users/1" });
				t.use(api)
					.onResponse("getUser")
					.assert((response) => {
						expectTypeOf(response.body).toEqualTypeOf<{ id: number; name: string }>();
						// @ts-expect-error - no such field
						return response.body.email === "";
					});
				// @ts-expect-error - a client gets no requests
				t.use(api).onRequest("getUser", { method: "GET", path: "/users/{id}" });
			});
		});
	});

	it("T-56: test(), only() and skip() take a name, a function that is not async, and metadata", () => {
		using((test) => {
			for (const add of [test, test.only, test.skip]) {
				expectTypeOf(add("name", () => {})).toEqualTypeOf<TestCase>();
				add("returns a step", (t) => t.use(api));
				add("returns a value", () => 1);
				add("metadata", () => {}, { id: "1", tags: ["smoke"], severity: "critical", epic: "Users" });
				// @ts-expect-error - no such field
				add("metadata", () => {}, { tag: ["smoke"] });
				// @ts-expect-error - no such severity
				add("metadata", () => {}, { severity: "high" });
				// @ts-expect-error - async
				add("async", async () => {});
				// @ts-expect-error - returns a promise
				add("promise", () => Promise.resolve(1));
				// @ts-expect-error - the function is missing
				add("missing");
				// @ts-expect-error - the name is missing
				add(() => {});
				// @ts-expect-error - options of Vitest are not taken
				add("options", { timeout: 1 }, () => {});
			}
			test("chain", () => {})
				.tags("smoke")
				.severity("critical")
				.issue("BUG-1");
			// @ts-expect-error - not a function of testurio
			test.each([1]);
			const { only } = test;
			// @ts-expect-error - only one at a time
			only.skip;
		});
	});

	it("T-56: test.describe() takes its two options, not both at once", () => {
		using((test) => {
			for (const add of [test.describe, test.describe.only, test.describe.skip]) {
				expectTypeOf(add("name", () => {})).toEqualTypeOf<void>();
				add("name", {}, () => {});
				add("name", { concurrent: true }, () => {});
				add("name", { concurrent: true, stopOnFailure: false }, () => {});
				add("name", { stopOnFailure: true }, () => {});
				add("name", { concurrent: false, stopOnFailure: true }, () => {});
				add("name", { stopOnFailure: Math.random() > 2 }, () => {});
				// @ts-expect-error - a failure cannot stop what runs already
				add("name", { concurrent: true, stopOnFailure: true }, () => {});
				// @ts-expect-error - misspelled
				add("name", { stopOnFailur: true }, () => {});
				// @ts-expect-error - true or false
				add("name", { concurrent: 1 }, () => {});
				// @ts-expect-error - async
				add("name", async () => {});
				// @ts-expect-error - async
				add("name", { concurrent: true }, async () => {});
				// @ts-expect-error - the function is missing
				add("name", { concurrent: true });
			}
		});
	});

	it("T-56: components may be kept, with the rules of core", () => {
		const protocol = new MemoryProtocol();
		unused(() => {
			const feed = new AsyncClient("feed", { protocol, targetAddress: address, autoConnect: true, lifetime: "run" });
			const mock = new Server("mock", { protocol: new HttpProtocol(), listenAddress: address, lifetime: "file" });
			scenarioTest({ components: [feed, mock] });
			// @ts-expect-error - no such lifetime
			new Server("mock", { protocol: new HttpProtocol(), listenAddress: address, lifetime: "forever" });
		});
	});
});

describe("types of scenarioTests()", () => {
	it("T-56: takes test cases and lists of them", () => {
		const list: TestCase[] = [one, two];
		const lists: TestCase[][] = [list];
		unused(() => {
			scenarioTests(users, [one, two]);
			scenarioTests(users, [one, two], { concurrent: true });
			scenarioTests(users, [one, two], { stopOnFailure: false });
			scenarioTests(users, [[one, two], one], { stopOnFailure: true, concurrent: true });
			scenarioTests(users, [[one, two]], { stopOnFailure: true });
			scenarioTests(users, list);
			scenarioTests(users, lists, { stopOnFailure: true });
			scenarioTests(users, [one], undefined);
			scenarioTests(users, [], { concurrent: true });

			const options: ScenarioTestsOptions = { stopOnFailure: true };
			const mixed: TestCaseList = [one, [two]];
			scenarioTests(users, [[one, two]], options);
			scenarioTests(users, lists, options);
			scenarioTests(users, mixed, options);
			const together = { concurrent: true };
			scenarioTests(users, [one, two], together);
			// @ts-expect-error - options in a variable may stop on a failure, and there is no list
			scenarioTests(users, [one, two], options);
			// @ts-expect-error - the same with a variable for the test cases
			scenarioTests(users, list, options);
			// @ts-expect-error - may be true
			scenarioTests(users, [one, two], { stopOnFailure: Math.random() > 2 });

			// @ts-expect-error - nothing to stop without a list of its own
			scenarioTests(users, [one, two], { stopOnFailure: true });
			// @ts-expect-error - the same with a variable
			scenarioTests(users, list, { stopOnFailure: true });
			// @ts-expect-error - one test case is no list
			scenarioTests(users, one);
			// @ts-expect-error - lists of lists have no meaning
			scenarioTests(users, [[[one]]]);
			// @ts-expect-error - a function is no test case
			scenarioTests(users, [() => {}]);
			// @ts-expect-error - a config is no scenario
			scenarioTests({ name: "Users", components }, [one]);
			// @ts-expect-error - the scenario is missing
			scenarioTests([one]);
			// @ts-expect-error - misspelled
			scenarioTests(users, [one], { concurent: true });
		});
		expect(lists).toHaveLength(1);
	});
});

describe("types of the reporter for Vitest", () => {
	it("T-115: a scenario may have a file", () => {
		expectTypeOf<ScenarioRef["file"]>().toEqualTypeOf<string | undefined>();
		const refs: ScenarioRef[] = [
			{ id: "1", name: "Users" },
			{ id: "1", name: "Users", file: "tests/users.test.ts" },
			// @ts-expect-error - a text
			{ id: "1", name: "Users", file: { path: "tests/users.test.ts" } },
			// @ts-expect-error - misspelled
			{ id: "1", name: "Users", files: "tests/users.test.ts" },
		];
		expect(refs).toHaveLength(4);
		const reporter: TestReporter = {
			name: "files",
			// @ts-expect-error - it may be missing
			onError: (_, { scenario }) => void scenario.file.length,
		};
		expect(reporter.name).toBe("files");
	});

	it("T-56: takes reporters of testurio, and stands in the config of Vitest", () => {
		const options: TesturioReporterOptions[] = [
			{},
			{ verbose: true, reporters: [new SilentReporter()] },
			{ reporters: Object.freeze([new SilentReporter()]) },
			// @ts-expect-error - misspelled
			{ reporter: [new SilentReporter()] },
			// @ts-expect-error - one reporter is no list
			{ reporters: new SilentReporter() },
			// @ts-expect-error - a reporter of Vitest belongs beside this one
			{ reporters: ["junit"] },
			// @ts-expect-error - the class
			{ reporters: [SilentReporter] },
			// @ts-expect-error - true or false
			{ verbose: "yes" },
			{ view: "auto" },
			{ view: "live" },
			{ view: "plain" },
			// @ts-expect-error - no such view
			{ view: "on" },
			// @ts-expect-error - a name, not true or false
			{ view: true },
		];
		expect(options).toHaveLength(13);
		unused(() => defineConfig({ test: { reporters: [new TesturioReporter({ verbose: true }), "junit"] } }));
		// @ts-expect-error - a list of options
		unused(() => new TesturioReporter([new SilentReporter()]));
	});
});
