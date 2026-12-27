/**
 * The line that a result shows for an error of a function of the user.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import {
	Client,
	DataSource,
	HttpProtocol,
	Server,
	scenario,
	type TestCaseBuilder,
	type TestCaseResult,
	testCase,
	expect as testurioExpect,
} from "testurio";
import { createError } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { expectCleanEnd } from "../helpers/clean-end";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const FILE = "tests/integration/thrown-places.integration.test.ts";
const lineIn = (file: string, text: string) =>
	readFileSync(file, "utf8")
		.split("\n")
		.findIndex((line) => line.includes(text)) + 1;
const at = (mark: string) => `${FILE}:${lineIn(FILE, `// LINE ${mark}`)}:`;

const user = { id: 7, name: "Alice" };
type User = typeof user;
type Predicate = (value: User) => boolean;
const read = async () => user;

/** The result of a test case with this check, all on one line, because step and check have places of their own */
async function check(predicate: (value: User) => unknown): Promise<TestCaseResult> {
	const store = new DataSource("db", { adapter: createFakeAdapter() });
	const result = await scenario({ name: "Places", components: [store] }).run(
		testCase("fails", (test) => {
			const db = test.use(store);
			db.exec("read", read).assert(predicate as Predicate); // LINE declared
		})
	);
	return result.testCases[0];
}

function expectPlace(result: TestCaseResult, place: string): void {
	const recorded = result.steps.flatMap(({ assertions = [] }) => assertions);
	for (const { sourceLocation } of [{ ...result.failure }, ...recorded]) {
		expect(sourceLocation?.replace(/\d+$/, "")).toBe(place);
	}
	expect(recorded).toHaveLength(1);
	const [last] = result.error?.split("\n").slice(-1) ?? [];
	expect(last).toMatch(/^ {2}At: test case "fails", /);
	expect(last?.endsWith(`, ${result.failure?.sourceLocation}`)).toBe(true);
}

function deep(levels: number, run: () => unknown): unknown {
	return levels === 0 ? run() : [deep(levels - 1, run)];
}

const CHECKS: Array<[string, (value: User) => unknown]> = [
	[
		"expect() of Vitest",
		(value) => {
			expect(value).toEqual({ id: 7, name: "Bob" }); // LINE expect() of Vitest
		},
	],
	[
		"node:assert",
		(value) => {
			assert.equal(value.name, "Bob"); // LINE node:assert
		},
	],
	[
		"a throw",
		(value) => {
			if (value.name !== "Bob") throw new Error("Not Bob"); // LINE a throw
		},
	],
	[
		"an error of the language",
		(value) => {
			JSON.parse(value.name); // LINE an error of the language
		},
	],
	[
		"expect() after await",
		async (value) => {
			await pause(1);
			expect(value.name).toBe("Bob"); // LINE expect() after await
		},
	],
	[
		"a throw after await",
		async () => {
			await pause(1);
			throw new Error("Not Bob"); // LINE a throw after await
		},
	],
	[
		"expect().resolves",
		async (value) => {
			await expect(pause(1, value.name)).resolves.toBe("Bob"); // LINE expect().resolves
		},
	],
	[
		"a promise without async",
		(value) =>
			pause(1).then(() => {
				expect(value.name).toBe("Bob"); // LINE a promise without async
			}),
	],
	[
		"a check below other functions",
		(value) =>
			deep(5, () => {
				expect(value.name).toBe("Bob"); // LINE a check below other functions
			}),
	],
	[
		"a message with lines of a stack",
		() => {
			assert.fail("Error: no\n    at callUser (/work/a.ts:1:2)\n    at /work/b.ts:3:4"); // LINE a message with lines of a stack
		},
	],
];

describe("A check that throws is shown at its own line", () => {
	it.each(CHECKS)("%s", async (name, predicate) => {
		expectPlace(await check(predicate), at(name));
	});

	it("in a function of another file", async () => {
		const helper = "tests/helpers/clean-end.ts";
		const result = await check(() => expectCleanEnd({ name: "db", getState: () => "started" }));
		expectPlace(result, `${helper}:${lineIn(helper, "expect(left.map(")}:`);
	});

	it("with the values and the reason", async () => {
		const failed = await check((value) => expect(value.name).toBe("Bob"));
		expect(failed.failure).toMatchObject({ status: "failed", expected: "Bob", actual: "Alice" });
		const broken = await check(() => {
			throw new Error("Not Bob");
		});
		expect(broken.failure).toMatchObject({ status: "broken", code: "ERR_HANDLER_THREW" });
		expect(broken.error).toContain('Not Bob\n  Thrown by: assert of exec() of DataSource "db" (Error)\n  At: ');
	});
});

/** An error with this stack */
const withStack = (descriptor: PropertyDescriptor) =>
	Object.defineProperty(new Error("no"), "stack", { configurable: true, ...descriptor });

const madeBefore = new Error("made at the level of the module");
const checkedBefore = (() => {
	try {
		return assert.equal(1, 2);
	} catch (error) {
		return error;
	}
})();

const DECLARED: Array<[string, () => unknown]> = [
	["a predicate that returns false", () => false],
	[
		"an error from the level of the module",
		() => {
			throw madeBefore;
		},
	],
	[
		"a failed check from the level of the module",
		() => {
			throw checkedBefore;
		},
	],
	[
		"an error of a library without a line of the user",
		() => {
			const frames = ["at query (/work/node_modules/pg/index.js:1:2)", "at async callUser (node:internal/x:3:4)"];
			throw withStack({ value: `Error: no\n    ${frames.join("\n    ")}` });
		},
	],
	[
		"an error without a stack",
		() => {
			throw withStack({ value: undefined });
		},
	],
	[
		"an error whose stack is a number",
		() => {
			throw withStack({ value: 7 });
		},
	],
	[
		"an error whose stack throws",
		() => {
			throw withStack({
				get: () => {
					throw new Error("the getter throws");
				},
			});
		},
	],
	["a check so far below that the stack does not show its call", () => deep(20, () => expect(1).toBe(2))],
	[
		"a text",
		() => {
			throw "text";
		},
	],
	[
		"a usage error",
		() => {
			throw createError("ERR_INVALID_ARGUMENT", {
				owner: "x",
				method: "y",
				argument: "z",
				expected: "a",
				received: "b",
			});
		},
	],
];

describe("The place of the declaration stays for", () => {
	it.each(DECLARED)("%s", async (_, predicate) => {
		expectPlace(await check(predicate), at("declared"));
	});

	it("an error that the test case made while it declared its steps", async () => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		const { testCases } = await scenario({ name: "Places", components: [store] }).run(
			testCase("fails", (test) => {
				const error = new Error("made too early");
				const fail = () => {
					throw error;
				};
				test.use(store).exec("read", read).assert(fail); // LINE early
			})
		);
		expectPlace(testCases[0], at("early"));
	});

	it("expect() of testurio has its own line, as before", async () => {
		const result = await check((value) => {
			testurioExpect(value.name).toBe("Bob"); // LINE testurio
		});
		expectPlace(result, at("testurio"));
	});
});

describe("Other functions of the user", () => {
	interface Api {
		get: { request: { method: "GET"; path: "/" }; response: { code: 200; body: { a: number } } };
	}
	type Http = HttpProtocol<Api>;
	const place = async (build: (test: TestCaseBuilder, client: Client<Http>, server: Server<Http>) => void) => {
		const protocol = new HttpProtocol<Api>();
		const server = new Server("mock", { protocol, listenAddress: { host: "127.0.0.1", port: 0 } });
		const client = new Client("api", { protocol, targetAddress: () => server.address });
		const { testCases } = await scenario({ name: "Places", components: [server, client] }).run(
			testCase("fails", (test) => build(test, client, server))
		);
		return testCases[0].failure?.sourceLocation;
	};
	const GET = { method: "GET", path: "/" } as const;

	it("a payload, a transform and a mock show the line that throws", async () => {
		const payload = await place((test, client) => {
			test.use(client).request("get", () => {
				throw new Error("no payload"); // LINE payload
			});
		});
		expect(payload).toContain(at("payload"));

		const answer = () => ({ code: 200, body: { a: 1 } }) as const;
		const transform = await place((test, client, server) => {
			test.use(client).request("get", GET);
			test.use(server).onRequest("get", GET).mockResponse(answer);
			test
				.use(client)
				.onResponse("get")
				.transform(() => {
					throw new Error("no transform"); // LINE transform
				});
		});
		expect(transform).toContain(at("transform"));

		const mock = await place((test, client, server) => {
			test.use(client).request("get", GET);
			test
				.use(server)
				.onRequest("get", GET)
				.mockResponse(() => {
					throw new Error("no mock"); // LINE mock
				});
		});
		expect(mock).toContain(at("mock"));
	});
});
