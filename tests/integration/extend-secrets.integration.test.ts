/**
 * A secret value of a component of testurio/extend is nowhere: not in the result, not in what a reporter gets, not
 * in the files of Allure.
 */

import { deepStrictEqual } from "node:assert";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import { AllureReporter } from "@testurio/reporter-allure";
import {
	Client,
	CodecError,
	expect as check,
	HttpProtocol,
	Server,
	stopKept,
	type TestCaseBuilder,
	type TestReporter,
	TestScenario,
	testCase,
} from "testurio";
import { defineComponent, event, moduleError, type StepMaker } from "testurio/extend";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { readable } from "../helpers/readable";

const VALUE = "hunter2";
const PIN = "735194620";
const HIDDEN_TEXT = "The value is secret, so this text is not shown.";

const FOLDER = path.resolve(import.meta.dirname, "../../temp/extend-secrets", randomUUID());
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));

interface Letter {
	text: string;
}
const letter = event<Letter, Letter>("letter", { secret: true });
const card = event<Letter, Letter>("postcard");
/** A schema whose error repeats the value */
const repeats = {
	parse: (value: Letter): Letter => {
		throw new Error(`"${value.text}" is not allowed`);
	},
};

const steps = (make: StepMaker<undefined, unknown>) => ({
	field: (name: string, secret?: boolean) => make.call(name, () => VALUE, { secret }),
	read: (secret?: boolean) =>
		make.call(
			"field",
			({ record }) => {
				record({ request: { typed: VALUE } });
				return VALUE;
			},
			{ secret }
		),
	/** The check of another library, with its own error */
	look: () =>
		make.check(
			"field toHaveText",
			() => {
				throw Object.assign(new Error(`Received: ${VALUE}`), { matcherResult: { actual: VALUE } });
			},
			{ secret: true }
		),
	type: () =>
		make.action(
			"field",
			({ record }) => {
				record({ request: { typed: VALUE } });
				throw Object.assign(new Error(`Received: ${VALUE}`), { matcherResult: {} });
			},
			{ secret: true }
		),
	send: () =>
		make.action(({ emit, fail }) => {
			emit(letter, { text: VALUE }).catch(fail);
			emit(card, { text: "x" }).catch(fail);
		}),
	/** Fields with a name that the component has added, also inside of a text and of bytes */
	account: () =>
		make.call("account", ({ record }) => {
			record({ request: { pin: PIN, owner: "Ann" } });
			return { pin: PIN, form: `user=ann&pin=${PIN}`, bytes: Buffer.from(JSON.stringify({ pin: PIN })) };
		}),
	onLetter: () => make.on(letter, { methods: ({ answer }) => ({ reply: answer }) }),
	waitLetter: (matcher?: (message: Letter) => boolean) =>
		make.wait(letter, { matcher, methods: ({ answer }) => ({ reply: answer }) }),
});

const post = (schema?: typeof repeats) =>
	defineComponent({
		kind: "Post",
		name: "post",
		role: "server",
		secrets: ["pin"],
		schema: schema && (() => schema),
		steps,
	});
type Post = ReturnType<typeof steps>;

/** Everything that a report could show, also of errors behind errors and in hex */
const shownOf = (value: unknown) =>
	readable(inspect(value, { depth: 20, showHidden: true, maxStringLength: null }) + JSON.stringify(value));

async function show(body: (post: Post, test: TestCaseBuilder) => void, schema?: typeof repeats) {
	const reported: unknown[] = [];
	const reporter: TestReporter = {
		name: "all",
		onStepComplete: (step) => {
			reported.push(step);
		},
		onTestCaseComplete: (one) => {
			reported.push(one);
		},
		onComplete: (all) => {
			reported.push(all);
		},
	};
	const component = post(schema);
	const resultsDir = path.join(FOLDER, randomUUID());
	const scenario = new TestScenario({ name: "s", components: [component] });
	scenario.addReporter(reporter);
	scenario.addReporter(new AllureReporter({ resultsDir }));
	const result = await scenario.run(testCase("one", (test) => body(test.use(component), test)));
	const files = readdirSync(resultsDir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
	expect(files.length).toBeGreaterThan(0);
	const written = readable(files.join("\n"));
	const shown = [shownOf(result), shownOf(reported), written].join("\n");
	return { one: result.testCases[0], shown, written };
}

/** What each does, its status and code, and what the error still tells */
const CASES: Array<[string, (post: Post) => void, string, string[]]> = [
	[
		"an operation like password, a wrong value in assert()",
		(p) => p.field("password").assert("is set", (v) => v === ""),
		"failed ERR_ASSERTION",
		["Assertion failed: is set", HIDDEN_TEXT, 'field("password")'],
	],
	[
		"an operation that the component has named in secrets",
		(p) => p.field("pin").assert((v) => v === ""),
		"failed ERR_ASSERTION",
		[HIDDEN_TEXT],
	],
	["secret: true, a wrong value", (p) => p.read(true).assert((v) => v === ""), "failed ERR_ASSERTION", [HIDDEN_TEXT]],
	[
		"expect() of testurio",
		(p) => p.read(true).assert((v) => void check(v).toBe("other")),
		"failed ERR_ASSERTION",
		[HIDDEN_TEXT],
	],
	[
		"expect() of Vitest",
		(p) => p.read(true).assert((v) => void expect(v).toBe("other")),
		"failed ERR_ASSERTION",
		[HIDDEN_TEXT],
	],
	[
		"node:assert",
		(p) => p.read(true).assert((v) => deepStrictEqual({ v }, { v: "other" })),
		"failed ERR_ASSERTION",
		[HIDDEN_TEXT],
	],
	[
		"a schema of zod that repeats the value",
		(p) => p.read(true).assert((v) => void z.literal("other", { error: `not ${v}` }).parse(v)),
		"",
		[HIDDEN_TEXT],
	],
	[
		"a check that throws with the value",
		(p) =>
			p.read(true).assert((v) => {
				throw new TypeError(`no ${v}`);
			}),
		"broken ERR_HANDLER_THREW",
		[HIDDEN_TEXT],
	],
	[
		"retry() until its limit",
		(p) => p.read(true).retry(() => true, { interval: 5, timeout: 40 }),
		"broken ERR_RETRY_TIMEOUT",
		[],
	],
	[
		"retry() that throws with the value",
		(p) =>
			p.read(true).retry((v) => {
				throw new Error(v);
			}),
		"broken ERR_HANDLER_THREW",
		[HIDDEN_TEXT],
	],
	["a check() of another library", (p) => p.look(), "failed ERR_ASSERTION", [HIDDEN_TEXT]],
	["an action() with a value", (p) => p.type(), "failed ERR_ASSERTION", [HIDDEN_TEXT]],
	[
		"a message of a secret event, wrong",
		(p) => {
			p.send();
			p.waitLetter().assert((m) => m.text === "");
		},
		"failed ERR_ASSERTION",
		[HIDDEN_TEXT],
	],
	[
		"a wait that ends, because the message is not the awaited one",
		(p) => {
			p.send();
			p.waitLetter((m) => m.text === "").timeout(60);
		},
		"broken ERR_WAIT_TIMEOUT",
		["Arrived instead: letter (1)"],
	],
	[
		"a matcher that throws with the value",
		(p) => {
			p.send();
			p.waitLetter((m) => {
				throw new Error(m.text);
			}).timeout(60);
		},
		"broken ERR_WAIT_TIMEOUT",
		[HIDDEN_TEXT],
	],
	[
		"transform() that throws with the value",
		(p) => {
			p.onLetter().transform((m) => {
				throw new Error(m.text);
			});
			p.send();
		},
		"broken ERR_HANDLER_THREW",
		[HIDDEN_TEXT],
	],
	[
		"an answer that throws with the value",
		(p) => {
			p.onLetter().reply((m) => {
				throw new Error(m.text);
			});
			p.send();
		},
		"broken ERR_HANDLER_THREW",
		[HIDDEN_TEXT],
	],
	[
		"validate(schema) whose error repeats the value",
		(p) => {
			p.send();
			p.waitLetter().validate(repeats);
		},
		"failed ERR_VALIDATION",
		[HIDDEN_TEXT],
	],
];

describe("T-21: a secret value", () => {
	it.each(CASES)("T-21: %s", async (_, body, expected, texts) => {
		const { one, shown } = await show(body);

		expect(one.status).not.toBe("passed");
		if (expected) expect(`${one.status} ${one.failure?.code}`).toBe(expected);
		for (const text of texts) expect(one.error).toContain(text);
		expect(one.error).toMatch(/extend-secrets\.integration\.test\.ts:\d+:\d+/);
		expect(shown).not.toContain(VALUE);
	});

	it("T-21: an automatic check with a schema of the module", async () => {
		const { one, shown } = await show((p) => {
			p.onLetter();
			p.send();
			p.waitLetter().timeout(60);
		}, repeats);

		expect(one.failure?.code).toBe("ERR_VALIDATION");
		expect(shown).not.toContain(VALUE);
	});

	it("T-21: a value that passes is recorded as ***, also what the module records", async () => {
		const { one, shown } = await show((p) => p.read(true).assert((v) => v === VALUE));

		expect(one.status).toBe("passed");
		expect(one.steps[0].metadata).toMatchObject({ request: "***", response: "***" });
		expect(shown).not.toContain(VALUE);
	});

	it("T-21: the message of a secret event is recorded as ***", async () => {
		const { one, shown } = await show((p) => {
			p.onLetter().reply((m) => m);
			p.send();
		});

		expect(one.error).toBeUndefined();
		expect(one.steps[0].metadata).toMatchObject({ message: "***" });
		expect(shown).not.toContain(VALUE);
	});

	it("T-21: secret: false shows the value of an operation like password", async () => {
		const { one } = await show((p) => p.field("password", false).assert("is set", () => false));

		expect(one.error).toContain(`Received: "${VALUE}"`);
	});

	it("T-21: without the word the value is recorded and shown", async () => {
		const { one, shown } = await show((p) => p.read().assert("is set", () => false));

		expect(one.error).toContain(`Received: "${VALUE}"`);
		expect(one.steps[0].metadata).toMatchObject({ response: VALUE });
		expect(shown).toContain(VALUE);
	});

	it("T-21: a name of secrets is hidden in fields, in a text and in bytes", async () => {
		const { one, shown } = await show((p) => p.account().assert("is another one", () => false));

		expect(one.failure?.code).toBe("ERR_ASSERTION");
		// The other fields are shown
		expect(one.error).toContain("user=ann&pin=***");
		expect(JSON.stringify(one.steps[0].metadata)).toContain('"owner":"Ann"');
		// Also not in the result object, which holds what the assertion has got (D-22)
		expect(shown).not.toContain(PIN);
	});
});

/** A name that testurio knows, and one that the component adds */
const FORM = { pin: PIN, password: VALUE, owner: "Ann" };
const note = event<typeof FORM, string>("note");

const form = defineComponent({
	kind: "Form",
	name: "form",
	role: "server",
	secrets: ["pin"],
	steps: (make) => ({
		read: () => make.call("data", () => ({ ...FORM })),
		look: () =>
			make.check("data", () => {
				deepStrictEqual(FORM, { ...FORM, owner: "Bob" });
			}),
		send: () =>
			make.action(({ emit, fail }) => {
				emit(note, FORM).catch(fail);
			}),
		onNote: () => make.on(note),
		waitNote: (matcher?: (message: typeof FORM) => boolean) => make.wait(note, { matcher }),
	}),
});

const OTHER = { ...FORM, owner: "Bob" };

/** What gets the value into the result object of a failed test case */
const IN_THE_OBJECT: Array<[string, (steps: ReturnType<typeof formSteps>) => void]> = [
	["assert()", (p) => p.read().assert("is of Bob", ({ owner }) => owner === "Bob")],
	["expect of testurio", (p) => p.read().assert((data) => void check(data).toEqual(OTHER))],
	["node:assert", (p) => p.read().assert((data) => deepStrictEqual(data, OTHER))],
	["check() of the module", (p) => p.look()],
	["retry() until its limit", (p) => p.read().retry(() => true, { interval: 5, timeout: 30 })],
	[
		"a hook",
		(p) => {
			p.onNote().assert("is of Bob", ({ owner }) => owner === "Bob");
			p.send();
		},
	],
	[
		"a wait",
		(p) => {
			p.send();
			p.waitNote().assert((data) => deepStrictEqual(data, OTHER));
		},
	],
	[
		"a matcher that throws",
		(p) => {
			p.send();
			p.waitNote((data) => {
				throw Object.assign(new Error("no"), { actual: data });
			}).timeout(40);
		},
	],
];
const formSteps = (test: TestCaseBuilder) => test.use(form);

describe("T-21: a name of secrets in the result object (D-22)", () => {
	it.each(IN_THE_OBJECT)("T-21: after %s", async (_, body) => {
		const reported: unknown[] = [];
		const scenario = new TestScenario({ name: "s", components: [form] });
		scenario.addReporter({
			name: "all",
			onStepComplete: (step) => {
				reported.push(step);
			},
			onTestCaseComplete: (one) => {
				reported.push(one);
			},
		});
		const resultsDir = path.join(FOLDER, randomUUID());
		scenario.addReporter(new AllureReporter({ resultsDir }));

		const result = await scenario.run(testCase("one", (test) => body(formSteps(test))));

		const [one] = result.testCases;
		expect(one.status).not.toBe("passed");
		const files = readdirSync(resultsDir, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
		const shown = [shownOf(result), shownOf(reported), readable(files.join("\n"))].join("\n");
		expect(shown).not.toContain(PIN);
		expect(shown).not.toContain(VALUE);
	});

	it("T-21: the other fields of the object are still there", async () => {
		const scenario = new TestScenario({ name: "s", components: [form] });

		const result = await scenario.run(
			testCase("one", (test) => {
				formSteps(test)
					.read()
					.assert((data) => deepStrictEqual(data, OTHER));
			})
		);

		const error = shownOf(result.testCases[0].failure?.error);
		expect(error).toContain("Ann");
		expect(error).toContain("***");
		expect(error).not.toContain(PIN);
	});

	it("T-21: a native component keeps the value in failure.error.actual, as in 0.10", async () => {
		const shop = new Server("shop", { protocol: new HttpProtocol(), listenAddress: { host: "127.0.0.1", port: 0 } });
		const api = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => shop.address });
		const route = { method: "GET", path: "/a" } as const;
		const scenario = new TestScenario({ name: "s", components: [shop, api] });

		const result = await scenario.run(
			testCase("one", (test) => {
				test
					.use(shop)
					.onRequest("a", route)
					.mockResponse(() => ({ code: 200, body: { ...FORM } }));
				test.use(api).request("a", route);
				test
					.use(api)
					.onResponse("a")
					.assert("is another one", () => false);
			})
		);

		const [one] = result.testCases;
		const object = shownOf(one.failure?.error);
		expect(one.failure?.code).toBe("ERR_ASSERTION");
		expect(object).toContain(PIN);
		expect(object).toContain(VALUE);
		expect(one.error).not.toContain(VALUE);
	});
});

/** D-22: what holds for every error that a module gives */
function postBox() {
	/** What close() and stop() throw */
	const later: { close?: unknown; stop?: unknown; start?: unknown } = {};
	const component = defineComponent({
		kind: "Post",
		name: "post",
		secrets: ["pin"],
		start: () => {
			if (later.start) throw later.start;
		},
		stop: () => {
			if (later.stop) throw later.stop;
		},
		testCase: {
			open: () => ({}),
			close: () => {
				if (later.close) throw later.close;
			},
		},
		steps: (make) => ({
			act: (run: () => unknown, secret?: boolean) =>
				make.action(
					"go",
					() => {
						run();
					},
					{ secret }
				),
			fails: (error: unknown, secret?: boolean) =>
				make.action(
					"go",
					({ fail }) => {
						fail(error);
					},
					{ secret }
				),
			value: (from: () => string, secret?: boolean) =>
				make.action(
					"go",
					async ({ value }) => {
						await value(from);
					},
					{ secret }
				),
			opens: () =>
				make.action("go", async ({ own }) => {
					await own();
				}),
		}),
	});
	const scenario = () => new TestScenario({ name: "s", components: [component] });
	const stepsIn = (test: TestCaseBuilder) => test.use(component);
	return { later, scenario, stepsIn };
}
type PostBox = ReturnType<typeof postBox>;
type PostSteps = ReturnType<PostBox["stepsIn"]>;

const DATA = { pin: PIN, name: "Ann" };

/** A failed check of testurio, with the value in its fields */
function failedCheck(value: unknown, other: unknown): unknown {
	try {
		check(value).toEqual(other);
	} catch (error) {
		return error;
	}
	return undefined;
}

const NAMED: Array<[string, (steps: PostSteps, later: PostBox["later"]) => void]> = [
	[
		"the cause of moduleError()",
		(p) =>
			p.act(() => {
				throw moduleError("post/NO", "refused Ann", { cause: DATA });
			}),
	],
	[
		"a cause of a cause",
		(p) =>
			p.act(() => {
				throw new Error("refused Ann", { cause: new Error("below", { cause: DATA }) });
			}),
	],
	[
		"a field of an error",
		(p) =>
			p.act(() => {
				throw Object.assign(new Error("refused Ann"), { response: DATA });
			}),
	],
	["fail() with a failed check", (p) => p.fails(failedCheck(DATA, "x"))],
	["fail() with a cause", (p) => p.fails(new Error("refused Ann", { cause: DATA }))],
	[
		"close()",
		(p, later) => {
			later.close = new Error("refused Ann", { cause: DATA });
			p.opens();
		},
	],
];

const WHOLLY: Array<[string, (steps: PostSteps) => void]> = [
	["fail() with a failed check", (p) => p.fails(failedCheck(VALUE, true), true)],
	[
		"the cause of an error",
		(p) =>
			p.act(() => {
				throw moduleError("post/NO", "refused", { cause: failedCheck(VALUE, "x") });
			}, true),
	],
	[
		"a field of an error",
		(p) =>
			p.act(() => {
				throw Object.assign(new Error("refused"), { answer: VALUE });
			}, true),
	],
	[
		"value() with a function that throws",
		(p) =>
			p.value(() => {
				throw new Error(`no ${VALUE}`);
			}, true),
	],
];

describe("T-21: every error that a module gives (D-22)", () => {
	it.each(NAMED)("T-21: names of secrets in %s", async (_, body) => {
		const { later, scenario, stepsIn } = postBox();

		const result = await scenario().run(testCase("one", (test) => body(stepsIn(test), later)));

		expect(result.passed).toBe(false);
		const shown = shownOf(result);
		expect(shown).not.toContain(PIN);
		expect(shown).toContain("Ann");
	});

	it.each(["start", "stop"] as const)("T-21: names of secrets in the error of %s()", async (name) => {
		const { later, scenario, stepsIn } = postBox();
		later[name] = new Error("refused Ann", { cause: DATA });

		const result = await scenario().run(testCase("one", (test) => stepsIn(test).opens()));

		expect(result.passed).toBe(false);
		expect(shownOf(result)).not.toContain(PIN);
		expect(shownOf(result)).toContain("Ann");
	});

	it.each(WHOLLY)("T-21: secret: true in %s", async (_, body) => {
		const { scenario, stepsIn } = postBox();

		const result = await scenario().run(testCase("one", (test) => body(stepsIn(test))));

		const [one] = result.testCases;
		expect(one.status).not.toBe("passed");
		expect(shownOf(result)).not.toContain(VALUE);
		expect(one.error).toMatch(/refused|is secret/);
	});

	it("T-21: the object of the user stays as it is, and the test gets a copy of the same class", async () => {
		class Refused extends Error {}
		const data = { ...DATA };
		const mine = new Refused("refused", { cause: data });
		const { scenario, stepsIn } = postBox();

		const result = await scenario().run(
			testCase("one", (test) =>
				stepsIn(test).act(() => {
					throw mine;
				})
			)
		);

		const given = result.testCases[0].failure?.error;
		expect(mine.cause).toBe(data);
		expect(data).toEqual(DATA);
		expect(given).not.toBe(mine);
		expect(given).toBeInstanceOf(Refused);
		expect(shownOf(result)).not.toContain(PIN);
	});

	it("T-21: an error without a secret is the one that was thrown", async () => {
		class Full extends Error {
			readonly #why = "full";
			get why() {
				return this.#why;
			}
		}
		const plain = new Full("no room", { cause: { name: "Ann" } });
		const { scenario, stepsIn } = postBox();

		const result = await scenario().run(
			testCase("one", (test) =>
				stepsIn(test).act(() => {
					throw plain;
				})
			)
		);

		expect(result.testCases[0].failure?.error).toBe(plain);
		expect(plain.why).toBe("full");
	});

	it.each<[string, (steps: PostSteps, error: Error) => void]>([
		[
			"fail() and a step",
			(p, error) => {
				p.fails(error);
				p.act(() => {
					throw error;
				});
			},
		],
		[
			"fail() twice",
			(p, error) => {
				p.fails(error);
				p.fails(error);
			},
		],
	])("T-21: an error with a secret, given to %s, is told once", async (_, body) => {
		const { scenario, stepsIn } = postBox();
		const mine = new Error("refused", { cause: DATA });

		const result = await scenario().run(testCase("one", (test) => body(stepsIn(test), mine)));

		expect(result.testCases[0].error?.split("refused")).toHaveLength(2);
	});

	it("T-21: value() without a secret says what the function of the test has thrown", async () => {
		const { scenario, stepsIn } = postBox();

		const result = await scenario().run(
			testCase("one", (test) =>
				stepsIn(test).value(() => {
					throw new Error("no name");
				})
			)
		);

		expect(result.testCases[0].error).toContain("no name");
	});
});

/** A field of a class, as the response of an HTTP client has it */
class Answer {
	readonly status = 40917;
	constructor(readonly pin: string) {}
}
/** What it holds is seen only through its functions */
class Sealed {
	readonly #data = { pin: PIN, name: "Ann" };
	get data() {
		return this.#data;
	}
	toJSON() {
		return this.#data;
	}
	[inspect.custom]() {
		return `Sealed { pin: ${this.#data.pin} }`;
	}
}
const withGetter = (value: object, name: string, get: () => unknown) =>
	Object.defineProperty(value, name, { get, enumerable: true, configurable: true });
const throws = () => {
	throw new Error("not readable");
};

/** What a module throws or gives to fail(), and what is still told of it */
const THROWN: Array<[string, () => unknown, string]> = [
	["a plain object", () => ({ pin: PIN, status: 40917 }), "40917"],
	["a plain object with password below", () => ({ status: 40917, body: { password: VALUE } }), "40917"],
	["a list", () => [{ pin: PIN, status: 40917 }], "40917"],
	["an object of a class", () => new Answer(PIN), "40917"],
	["an object of a class as cause", () => new Error("refused", { cause: new Answer(PIN) }), "40917"],
	[
		"an object of a class as a field",
		() => Object.assign(new Error("refused"), { response: new Answer(PIN) }),
		"40917",
	],
	[
		"a class that shows its private fields",
		() => Object.assign(new Error("refused"), { response: new Sealed() }),
		"refused",
	],
	[
		"a getter of its class (V1)",
		() => {
			class Refused extends Error {
				readonly #pin = PIN;
				get request() {
					return { pin: this.#pin };
				}
			}
			return Object.assign(new Refused("refused"), { status: 40917 });
		},
		"40917",
	],
	[
		"a field with a symbol as its name (V2)",
		() => Object.assign(new Error("refused"), { [Symbol("pin")]: PIN, status: 40917 }),
		"40917",
	],
	["a field that is not enumerable", () => Object.defineProperty(new Error("refused"), "sent", { value: DATA }), "Ann"],
	[
		"a getter of the error that throws",
		() => withGetter(Object.assign(new Error("refused"), { pin: PIN, status: 40917 }), "bad", throws),
		"40917",
	],
	[
		"a getter of its cause that throws",
		() => new Error("refused", { cause: withGetter({ pin: PIN, status: 40917 }, "bad", throws) }),
		"40917",
	],
	[
		"an object that nobody can read",
		() =>
			Object.assign(new Error("refused"), {
				pin: PIN,
				bad: new Proxy({}, { ownKeys: throws, getPrototypeOf: throws }),
			}),
		"refused",
	],
	[
		"a cause that leads back to the error",
		() => {
			const holder: { pin: string; status: number; error?: Error } = { pin: PIN, status: 40917 };
			const error = new Error("refused", { cause: holder });
			holder.error = error;
			return error;
		},
		"40917",
	],
	[
		"a frozen error",
		() => Object.freeze(Object.assign(new Error("refused"), { response: Object.freeze({ pin: PIN, status: 40917 }) })),
		"40917",
	],
	[
		"Headers of fetch()",
		() => Object.assign(new Error("refused"), { headers: new Headers({ pin: PIN, authorization: VALUE }) }),
		"refused",
	],
	[
		"a function with fields",
		() => Object.assign(new Error("refused"), { client: Object.assign(() => 1, { defaults: { pin: PIN } }) }),
		"refused",
	],
];

it("T-21: a name of secrets in the error that stop() of a kept component gives to stopKept()", async () => {
	const box = defineComponent({
		kind: "Box",
		name: "box",
		lifetime: "file",
		secrets: ["pin"],
		stop: () => {
			throw Object.assign(new Error("the lid is stuck"), { pin: PIN, status: 40917 });
		},
		steps: (make) => ({ idle: () => make.action(() => {}) }),
	});
	await new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).idle()));

	const [error, ...others] = await stopKept();

	expect(others).toEqual([]);
	expect(error.message).toContain("the lid is stuck");
	expect(error.cause).toMatchObject({ pin: "***", status: 40917 });
	expect(shownOf(error)).not.toContain(PIN);
});

describe("T-21: what a module can throw, with a secret in it (D-22)", () => {
	const run = async (body: (p: PostSteps) => void) => {
		const { scenario, stepsIn } = postBox();
		const result = await scenario().run(testCase("one", (test) => body(stepsIn(test))));
		return { result, one: result.testCases[0], shown: shownOf(result) };
	};
	const throwing = (make: () => unknown) => () => {
		throw make();
	};

	it.each(THROWN)("T-21: %s", async (_, make, told) => {
		const { one, shown } = await run((p) => p.act(throwing(make)));

		expect(one.status).toBe("broken");
		expect(shown).not.toContain(PIN);
		expect(shown).not.toContain(VALUE);
		expect(shown).toContain(told);
	});

	it.each(THROWN)("T-21: %s, in a rejected promise", async (_, make) => {
		const { one, shown } = await run((p) => p.value(() => Reflect.apply(throwing(make), undefined, [])));

		expect(one.status).toBe("broken");
		expect(shown).not.toContain(PIN);
		expect(shown).not.toContain(VALUE);
	});

	it.each(THROWN)("T-21: %s, given to fail()", async (_, make) => {
		const { one, shown } = await run((p) => p.fails(make()));

		expect(one.status).toBe("broken");
		expect(shown).not.toContain(PIN);
		expect(shown).not.toContain(VALUE);
	});

	it.each(THROWN)("T-21: %s, in a step with secret: true, which tells nothing of it", async (_, make) => {
		const { one, shown } = await run((p) => p.act(throwing(make), true));

		expect(one.status).toBe("broken");
		for (const text of [PIN, VALUE, "40917", "Ann"]) expect(shown).not.toContain(text);
	});

	it("T-21: the error of a codec, whose text has the data, in a step with secret: true", async () => {
		const broken = () => CodecError.decodeError("json", new Error(`no JSON: ${VALUE}`), VALUE);
		const { one, shown } = await run((p) => p.act(throwing(broken), true));

		expect(one.failure?.code).toBe("ERR_DECODE");
		expect(one.error).toContain(`Failed to decode a message with json codec: ${HIDDEN_TEXT}`);
		expect(shown).not.toContain(VALUE);
	});

	it("T-21: the error of the module stays as it is", async () => {
		const answer = new Answer(PIN);
		const mine = Object.assign(new Error("refused", { cause: answer }), { list: [answer] });

		await run((p) => p.act(throwing(() => mine)));

		expect(mine.cause).toBe(answer);
		expect(mine.list).toEqual([answer]);
		expect(answer.pin).toBe(PIN);
	});

	it("T-21: what has no secret is the object of the module, also in the copy", async () => {
		const other = new Map([["a", new Date(0)]]);
		const { one } = await run((p) => p.act(throwing(() => Object.assign(new Error("refused"), { pin: PIN, other }))));
		const plain = { status: 40917 };
		const second = await run((p) => p.act(throwing(() => plain)));

		expect(one.failure?.error).toMatchObject({ pin: "***" });
		expect(Reflect.get(Object(one.failure?.error), "other")).toBe(other);
		expect(second.one.failure?.error).toBe(plain);
	});
});

/** With getters, toJSON() and the function of node:util that read private fields */
class Refused extends Error {
	readonly #data: { pin: string; name: string };
	constructor(
		message: string,
		readonly sent: object
	) {
		super(message);
		this.name = "Refused";
		this.#data = { ...DATA };
	}
	get data() {
		return this.#data;
	}
	get owner() {
		return this.#data.name;
	}
	get pin() {
		return this.#data.pin;
	}
	toJSON() {
		return { message: this.message, data: this.#data };
	}
	[inspect.custom]() {
		return `Refused by ${this.#data.name}`;
	}
}

describe("T-21: the copy of an error with private fields (D-22)", () => {
	const copyOf = async (secret?: boolean) => {
		const { scenario, stepsIn } = postBox();
		const mine = new Refused("refused", DATA);
		const result = await scenario().run(
			testCase("one", (test) =>
				stepsIn(test).act(() => {
					throw mine;
				}, secret)
			)
		);
		const given = result.testCases[0].failure?.error;
		if (!(given instanceof Refused)) throw new Error("not of the class");
		return { mine, given, result };
	};

	it("T-21: its getters give what they give, without the secret", async () => {
		const { mine, given } = await copyOf();

		expect(given).not.toBe(mine);
		expect(given.owner).toBe("Ann");
		expect(given.data).toEqual({ pin: "***", name: "Ann" });
		expect(given.pin).toBe("***");
		expect(mine.data).toEqual(DATA);
	});

	it("T-21: a report can print it, and finds no secret", async () => {
		const { given, result } = await copyOf();

		expect(inspect(given, { getters: true, showHidden: true })).toContain("refused");
		expect(JSON.parse(JSON.stringify(given))).toMatchObject({ data: { pin: "***", name: "Ann" } });
		expect(shownOf(result)).not.toContain(PIN);
	});

	it("T-21: with secret: true they give nothing", async () => {
		const { given, result } = await copyOf(true);

		expect([given.owner, given.data, given.pin]).toEqual([undefined, undefined, undefined]);
		expect(inspect(given, { getters: true, showHidden: true })).toContain("refused");
		expect(shownOf(result)).not.toContain("Ann");
	});
});

describe("T-21: one error object in a normal step and in one with secret: true", () => {
	const both = async (error: unknown, order: Array<boolean | undefined>) => {
		const { scenario, stepsIn } = postBox();
		const { testCases } = await scenario().run(
			order.map((secret, index) =>
				testCase(`case ${index}`, (test) =>
					stepsIn(test).act(() => {
						throw error;
					}, secret)
				)
			)
		);
		return testCases;
	};

	it.each([
		["the normal one first", [undefined, true]],
		["the secret one first", [true, undefined]],
	])("T-21: a failed check, %s", async (_, order) => {
		const cases = await both(failedCheck(VALUE, "x"), order);

		order.forEach((secret, index) => {
			const shown = shownOf(cases[index]);
			expect(cases[index].status).toBe("failed");
			if (secret) expect(shown).not.toContain(VALUE);
			else expect(shown).toContain(VALUE);
		});
	});

	it("T-21: an error with a field, whose text names only its own place", async () => {
		const [, second] = await both(Object.assign(new Error("refused"), { answer: VALUE }), [undefined, true]);

		expect(shownOf(second)).not.toContain(VALUE);
		expect(second.error).toContain("refused");
		expect(second.error).toContain('test case "case 1"');
		expect(second.error).not.toContain('test case "case 0"');
	});
});

/** A module whose errors come by track() and reject() */
function trackedPost() {
	const line = event<string>("line");
	return defineComponent({
		kind: "Post",
		name: "post",
		secrets: ["pin"],
		steps: (make) => ({
			tracks: (error: unknown, secret = false) =>
				make.action(
					"go",
					({ track }) => {
						track(Promise.reject(error));
					},
					{ secret }
				),
			rejects: (error: Error, secret = false) =>
				make.action(
					"go",
					({ reject }) => {
						reject(error, { event: line });
					},
					{ secret }
				),
			waitLine: () => make.wait(line).timeout(200),
		}),
	});
}

function failedCheck3(value: unknown): unknown {
	try {
		deepStrictEqual(value, "x");
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("T-21: a secret in an error that is given to track() or reject()", () => {
	const stepsOfPost = (test: TestCaseBuilder, component: ReturnType<typeof trackedPost>) => test.use(component);
	type Post = ReturnType<typeof stepsOfPost>;
	const DATA3 = { pin: PIN, name: "Ann" };

	async function shownBy(body: (post: Post) => void) {
		const reported: unknown[] = [];
		const reporter: TestReporter = {
			name: "all",
			onStepComplete: (step) => {
				reported.push(step);
			},
			onTestCaseComplete: (one) => {
				reported.push(one);
			},
			onComplete: (all) => {
				reported.push(all);
			},
		};
		const component = trackedPost();
		const resultsDir = path.join(FOLDER, randomUUID());
		const scenario = new TestScenario({ name: "s", components: [component] });
		scenario.addReporter(reporter);
		scenario.addReporter(new AllureReporter({ resultsDir }));
		const result = await scenario.run(testCase("one", (test) => body(stepsOfPost(test, component))));
		const files = readdirSync(resultsDir, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
		const shown = [shownOf(result), shownOf(reported), readable(files.join("\n"))].join("\n");
		return { one: result.testCases[0], shown };
	}

	const NAMES: Array<[string, (post: Post) => void]> = [
		["track(), a failed check with the object", (p) => p.tracks(failedCheck3(DATA3))],
		[
			"reject(), the object as the cause",
			(p) => {
				p.rejects(new Error("refused Ann", { cause: DATA3 }));
				p.waitLine();
			},
		],
	];
	const WHOLE: Array<[string, (post: Post) => void]> = [
		["track(), a failed check", (p) => p.tracks(failedCheck3(VALUE), true)],
		["track(), a cause", (p) => p.tracks(new Error("refused", { cause: VALUE }), true)],
		[
			"reject(), a cause",
			(p) => {
				p.rejects(new Error("refused", { cause: VALUE }), true);
				p.waitLine();
			},
		],
	];

	it.each(NAMES)("T-21: names of secrets in %s", async (_, body) => {
		const { one, shown } = await shownBy(body);

		expect(one.status).not.toBe("passed");
		expect(shown).not.toContain(PIN);
		expect(shown).toContain("Ann");
	});

	it.each(WHOLE)("T-21: secret: true in %s", async (_, body) => {
		const { one, shown } = await shownBy(body);

		expect(one.status).not.toBe("passed");
		expect(shown).not.toContain(VALUE);
		expect(one.error).toMatch(/refused|is secret/);
	});
});
