/**
 * Functions of the user that throw something.
 */

import {
	DataSource,
	Publisher,
	Subscriber,
	type TestCaseBuilder,
	type TestReporter,
	TestScenario,
	type TesturioError,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { describe, expect, it, vi } from "vitest";
import { RECEIVERS } from "../helpers/all-components";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

class ErrorWithGetter extends Error {
	override get message(): string {
		throw new Error("the getter throws");
	}
}

const THROWN: Array<[string, unknown, string]> = [
	["an Error", new Error("boom"), "boom"],
	["a text", "text", "text"],
	["undefined", undefined, "undefined was thrown"],
	["null", null, "null was thrown"],
	["an object", { code: 7 }, '{ "code": 7 } was thrown'],
	["an Error with a getter that throws", new ErrorWithGetter(), "Error without a message"],
	["a frozen Error", Object.freeze(new Error("frozen")), "frozen"],
];

/** Run one test case; gives every error of the component `target` and the calls of a reporter */
async function run(target: Component, components: Component[], build: (test: TestCaseBuilder) => void) {
	const steps = vi.spyOn(target, "executeStep");
	const reporter = {
		name: "spy",
		onStart: vi.fn(),
		onTestCaseStart: vi.fn(),
		onTestCaseComplete: vi.fn(),
		onError: vi.fn(),
		onComplete: vi.fn(),
	} satisfies TestReporter;
	const scenario = new TestScenario({ name: "Functions", components }).addReporter(reporter);
	const result = await scenario.run(testCase("throws", build));
	const rejected = steps.mock.settledResults.filter(({ type }) => type === "rejected").map(({ value }) => value);
	const errors: TesturioError[] = [...rejected, ...(target.getUnhandledErrors?.() ?? [])];
	expect(reporter.onComplete).toHaveBeenCalledTimes(1);
	return { result, errors };
}

type Thrower = () => never;

const PLACES: Record<string, (fail: Thrower) => Promise<Awaited<ReturnType<typeof run>>>> = {
	predicate: async (fail) => {
		const { components, target, build } = await RECEIVERS.Subscriber();
		return run(target, components, (test) => build(test).assert("d", fail));
	},
	transform: async (fail) => {
		const { publisher, subscriber } = queue();
		return run(subscriber, [publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", { n: 1 });
			test.use(subscriber).waitMessage("orders").timeout(500).transform(fail);
		});
	},
	"exec callback": async (fail) => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		return run(store, [store], (test) => {
			test.use(store).exec(async () => fail());
		});
	},
	"payload factory": async (fail) => {
		const { publisher } = queue();
		return run(publisher, [publisher], (test) => {
			test.use(publisher).publish("orders", fail);
		});
	},
	mock: async (fail) => runServer((hook) => hook.mockResponse(fail)),
	"delay function": async (fail) => runServer((hook) => hook.delay(fail)),
};

function queue() {
	const adapter = createFakeMQAdapter();
	return { publisher: new Publisher("pub", { adapter }), subscriber: new Subscriber("sub", { adapter }) };
}

interface ServerHook {
	mockResponse(handler: Thrower): unknown;
	delay(ms: Thrower): unknown;
}

async function runServer(add: (hook: ServerHook) => void) {
	const { components, target, build } = await RECEIVERS.Server();
	return run(target, components, (test) => add(build(test) as unknown as ServerHook));
}

describe.each(Object.keys(PLACES))("A %s that throws", (place) => {
	it.each(THROWN)("T-USE-68: %s", async (_, thrown, text) => {
		const { result, errors } = await PLACES[place](() => {
			throw thrown;
		});

		expect(result.passed).toBe(false);
		expect(result.testCases[0].error).toContain("Thrown by: ");
		expect(errors[0]).toMatchObject({ name: "TesturioError", code: "ERR_HANDLER_THREW" });
		expect(errors[0].cause).toBe(thrown);
		const [title] = errors[0].message.split("\n");
		expect(title).toContain(text);
		expect(title).not.toContain("[object Object]");
	});
});

describe("Matchers", () => {
	const wait = (matcher: () => boolean) => {
		const { publisher, subscriber } = queue();
		return run(subscriber, [publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", { n: 1 });
			test.use(subscriber).waitMessage("orders", { matcher }).timeout(50);
		});
	};
	/** The other hook takes the message, so that only the matcher is wrong */
	const observe = (matcher: () => boolean) => {
		const { publisher, subscriber } = queue();
		return run(subscriber, [publisher, subscriber], (test) => {
			test.use(subscriber).onMessage("orders", { matcher });
			test.use(publisher).publish("orders", { n: 1 });
			test.use(subscriber).waitMessage("orders").timeout(500);
		});
	};

	it.each(THROWN)("T-USE-68: a matcher that throws %s", async (_, thrown, text) => {
		const { result, errors } = await wait(() => {
			throw thrown;
		});

		expect(result.passed).toBe(false);
		const error = errors.find(({ code }) => code === "ERR_MATCHER_THREW");
		expect(error?.cause).toBe(thrown);
		expect(error?.message).toContain(text);
		expect(error?.message).not.toContain("[object Object]");
	});

	it("T-USE-69: an error of a matcher is part of the timeout", async () => {
		const { result, errors } = await wait(() => {
			throw new TypeError("no such field");
		});

		expect(errors[0]).toMatchObject({ code: "ERR_WAIT_TIMEOUT", cause: { code: "ERR_MATCHER_THREW" } });
		expect(result.testCases[0].error).toContain("its matcher threw TypeError: no such field");
	});

	it("T-USE-69: an error of a matcher fails a test case that passed otherwise", async () => {
		const { result, errors } = await observe(() => {
			throw new TypeError("no such field");
		});

		expect(result.testCases[0].steps.map((step) => step.passed)).toEqual([true, true, true]);
		expect(result.passed).toBe(false);
		expect(result.testCases[0].error).toMatch(/matcher of onMessage\("orders"\).* threw TypeError: no such field/);
		expect(errors.map(({ code }) => code)).toEqual(["ERR_MATCHER_THREW"]);
	});

	it("T-USE-69: a matcher cannot be asynchronous", async () => {
		const matcher = async () => true;
		const { result, errors } = await observe(matcher as unknown as () => boolean);

		expect(result.passed).toBe(false);
		expect(errors[0]).toMatchObject({ name: "UsageError", code: "ERR_INVALID_ARGUMENT" });
		expect(errors[0].message).toContain("matchers are synchronous");
	});

	it("T-USE-69: a truthy result is a match", async () => {
		const matcher = () => "x";
		const { result } = await wait(matcher as unknown as () => boolean);

		expect(result.passed, result.error).toBe(true);
	});
});
