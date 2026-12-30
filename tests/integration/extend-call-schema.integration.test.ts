/**
 * make.call() with a schema in a component of testurio/extend: the schema only checks, the test gets the value of the
 * function, and another form of the answer fails the step.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { inspect } from "node:util";
import {
	Client,
	HttpProtocol,
	type SchemaLike,
	Server,
	type TestCaseBuilder,
	type TestCaseResult,
	TestScenario,
	testCase,
} from "testurio";
import { defineComponent } from "testurio/extend";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readable } from "../helpers/readable";

const VALUE = "hunter2";
const HIDDEN_TEXT = "The value is secret, so this text is not shown.";

const Sent = z.object({ id: z.string(), tries: z.array(z.number()).default([]) });
interface Mail {
	id: string;
}

const api = defineComponent({
	kind: "MailApi",
	name: "mail",
	secrets: ["pin"],
	steps: (make) => ({
		send: (answer: () => unknown) => make.call("to ann", answer, { schema: Sent }),
		own: (answer: () => unknown, schema: SchemaLike, secret?: boolean) =>
			make.call("to ann", answer, { schema: { "~standard": Sent["~standard"], parse: schema.parse }, secret }),
	}),
});
const stepsOf = (test: TestCaseBuilder) => test.use(api);

async function one(body: (mail: ReturnType<typeof stepsOf>) => void): Promise<TestCaseResult> {
	const scenario = new TestScenario({ name: "s", components: [api] });
	const { testCases } = await scenario.run(testCase("one", (test) => body(stepsOf(test))));
	return testCases[0];
}

const AT =
	/\n {2}At: test case "one", step 1\/1 send\("to ann"\), MailApi "mail", tests\/integration\/extend-call-schema\.integration\.test\.ts:\d+:\d+/;
const shownOf = (result: TestCaseResult) =>
	readable(inspect(result, { depth: 20, showHidden: true, maxStringLength: null }) + JSON.stringify(result));

/** As a schema of another library, with the value in its words */
const loud: SchemaLike<Mail> = {
	parse: (value) => {
		const { pin } = Object(value);
		throw Object.assign(new Error(`Expected number but received "${pin}"`), {
			issues: [{ path: ["pin"], message: `Expected number but received "${pin}"` }],
		});
	},
};

describe("T-29: call() with a schema", () => {
	it("T-29: the test and the record get the value of the function, and not what parse() returns", async () => {
		const seen: unknown[] = [];

		const result = await one((mail) => {
			mail
				.send(() => ({ id: "m1", more: 1 }))
				.assert((sent) => {
					seen.push(sent);
					return true;
				});
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ id: "m1", more: 1 }]);
		expect(result.steps[0].metadata).toEqual({ response: { id: "m1", more: 1 } });
	});

	it("T-29: a schema that writes into the value does not change what the test gets", async () => {
		const seen: unknown[] = [];
		const writes: SchemaLike = {
			parse: (value) => Object.assign(Object(value), { id: "CHANGED" }),
		};

		const result = await one((mail) => {
			mail
				.own(() => ({ id: "m1" }), writes)
				.assert((sent) => {
					seen.push(sent);
					return true;
				});
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ id: "m1" }]);
	});

	it("T-29: another form fails the step, and the function of the test is not asked", async () => {
		let asked = 0;

		const result = await one((mail) => {
			mail
				.send(() => ({ messageId: "m2" }))
				.assert(() => {
					asked++;
					return true;
				});
		});

		expect(result.status).toBe("failed");
		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(asked).toBe(0);
		expect(result.error?.split("\n").slice(0, 2)).toEqual([
			'Validation failed: result "to ann" of MailApi "mail" does not match its schema.',
			"  id: Invalid input: expected string, received undefined",
		]);
		expect(result.error).toContain("Received: {");
		expect(result.error).toContain('"messageId": "m2"');
		expect(result.error).not.toContain("Caused by");
		expect(result.error).toMatch(AT);
	});

	it("T-29: the words are those of validate() of a native component", async () => {
		const Body = z.object({ body: z.object({ id: z.string() }) });
		const shop = new Server("shop", { protocol: new HttpProtocol(), listenAddress: { host: "127.0.0.1", port: 0 } });
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => shop.address });
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ get: () => make.call("buy", () => ({ body: { id: 5 } }), { schema: Body }) }),
		});
		const route = { method: "GET", path: "/buy" } as const;
		const scenario = new TestScenario({ name: "s", components: [shop, client, box] });

		const { testCases } = await scenario.run(
			testCase("native", (test) => {
				test
					.use(shop)
					.onRequest("buy", route)
					.mockResponse(() => ({ code: 200, body: { id: 5 } }));
				test.use(client).request("buy", route);
				test.use(client).onResponse("buy").validate(Body);
			}),
			testCase("kit", (test) => {
				test.use(box).get();
			})
		);

		const [native, kit] = testCases.map(({ status, failure, error = "" }) => ({
			status,
			code: failure?.code,
			// The first line says what has been checked, the second what is wrong
			lines: error.split("\n").slice(0, 2),
		}));
		expect(native.lines[0]).toBe('Validation failed: response "buy" of Client "api" does not match its schema.');
		expect(kit).toEqual({
			...native,
			lines: ['Validation failed: result "buy" of Box "box" does not match its schema.', native.lines[1]],
		});
	});

	it("T-29: with retry() another form ends the step at once, after one try", async () => {
		let tries = 0;
		let asked = 0;

		const result = await one((mail) => {
			mail
				.send(() => {
					tries++;
					return { id: 5 };
				})
				.retry(
					() => {
						asked++;
						return true;
					},
					{ interval: 1, timeout: 2000 }
				);
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect([tries, asked]).toEqual([1, 0]);
	});

	it("T-29: with retry() each result is checked, and an error of the function is tried again", async () => {
		let n = 0;
		let checked = 0;
		const counting: SchemaLike<Mail> = {
			parse: (value) => {
				checked++;
				return Sent.parse(value);
			},
		};

		const result = await one((mail) => {
			mail
				.own(() => {
					if (++n < 3) throw new Error("not there yet");
					return { id: `m${n}` };
				}, counting)
				.retry((sent) => sent.id !== "m5", { interval: 1 })
				.assert("the fifth", (sent) => sent.id === "m5");
		});

		expect(result.error).toBeUndefined();
		expect([n, checked]).toEqual([5, 3]);
	});

	it("T-29: parse() may return a promise", async () => {
		const later = {
			parse: async (value: unknown): Promise<Mail> => {
				await sleep(5);
				return Sent.parse(value);
			},
		};

		const right = await one((mail) => {
			mail.own(() => ({ id: "a" }), later).assert((sent) => sent.id === "a");
		});
		const wrong = await one((mail) => {
			mail.own(() => ({ id: 1 }), later);
		});

		expect(right.error).toBeUndefined();
		expect(wrong.failure?.code).toBe("ERR_VALIDATION");
		expect(wrong.error).toContain("id: Invalid input");
	});

	it("T-29: any object with parse(), whose text is told", async () => {
		const result = await one((mail) => {
			mail.own(() => ({ id: 1 }), {
				parse: () => {
					throw new Error("no such mail");
				},
			});
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain("no such mail");
	});

	it("T-29: secret: true hides the value and what the library says", async () => {
		const result = await one((mail) => {
			mail.own(() => ({ pin: VALUE }), loud, true);
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain(HIDDEN_TEXT);
		expect(shownOf(result)).not.toContain(VALUE);
	});

	it("T-29: of a field of secrets the path is told, and not the words of the library", async () => {
		const result = await one((mail) => {
			mail.own(() => ({ pin: VALUE, id: 1 }), loud);
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain("\n  pin: *** (the value is secret)\n");
		expect(result.error).toContain('"id": 1');
		expect(shownOf(result)).not.toContain(VALUE);
	});
});

describe("T-29: call() with a schema and a limit", () => {
	it("T-29: a parse() that never ends is ended by the limit of the call", async () => {
		let asked = 0;

		const result = await one((mail) => {
			mail
				.own(() => ++asked, { parse: () => new Promise<Mail>(() => {}) })
				.assert(() => true)
				.timeout(100);
		});

		expect(result.failure?.code).toBe("ERR_ACTION_TIMEOUT");
		expect(result.duration).toBeLessThan(700);
		expect(asked).toBe(1);
	});
});
