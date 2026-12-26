/**
 * Checks of the arguments of steps and handlers. A mistake is reported at its own line.
 */

import { DataSource, TestScenario, TesturioError, testCase } from "testurio";
import type { Step } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { call, idleComponents } from "../helpers/all-components";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const GET_ITEM = { method: "GET", path: "/item" } as const;

/** New hook builders of steps that never run, by their method */
function hooks() {
	const { client, server, asyncClient, asyncServer, subscriber, dataSource } = idleComponents();
	const context = { phase: "test", registerStep: (_: Step) => {} };
	const steps = {
		client: client.createStepBuilder(context),
		server: server.createStepBuilder(context),
		asyncClient: asyncClient.createStepBuilder(context),
		asyncServer: asyncServer.createStepBuilder(context),
		subscriber: subscriber.createStepBuilder(context),
		dataSource: dataSource.createStepBuilder(context),
	};
	steps.client.request("getItem", GET_ITEM);
	return {
		"Client.onResponse": steps.client.onResponse("getItem"),
		"Client.waitResponse": steps.client.waitResponse("getItem"),
		"Server.onRequest": steps.server.onRequest("getItem", GET_ITEM),
		"Server.waitRequest": steps.server.waitRequest("getItem", GET_ITEM),
		"Server.onResponse": steps.server.onResponse("getItem", GET_ITEM),
		"AsyncClient.onEvent": steps.asyncClient.onEvent("pong"),
		"AsyncClient.waitEvent": steps.asyncClient.waitEvent("pong"),
		"AsyncClient.waitDisconnect": steps.asyncClient.waitDisconnect(),
		"AsyncServer.onMessage": steps.asyncServer.onMessage("ping"),
		"AsyncServer.waitMessage": steps.asyncServer.waitMessage("ping"),
		"AsyncServer.waitConnection": steps.asyncServer.waitConnection("link"),
		"AsyncServer.waitDisconnect": steps.asyncServer.waitDisconnect("link"),
		"AsyncServer.onEvent": steps.asyncServer.onEvent("pong"),
		"Subscriber.onMessage": steps.subscriber.onMessage("orders"),
		"Subscriber.waitMessage": steps.subscriber.waitMessage("orders"),
		"DataSource.exec": steps.dataSource.exec(async () => 1),
	};
}

type HookName = keyof ReturnType<typeof hooks>;
const HOOKS = Object.keys(hooks()) as HookName[];
const having = (method: string) => HOOKS.filter((name) => method in hooks()[name]);

function failure(run: () => unknown): TesturioError {
	try {
		run();
	} catch (error) {
		if (error instanceof TesturioError) return error;
		throw error;
	}
	throw new Error("Expected a TesturioError");
}

function refusal(target: object, method: string, ...args: unknown[]): TesturioError {
	const error = failure(() => call(target, method, ...args));
	expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_ARGUMENT", details: { method } });
	return error;
}

const NO_DURATIONS = [Number.NaN, -1, Number.POSITIVE_INFINITY, "100", null, 2 ** 31];

describe("Durations", () => {
	it.each(HOOKS)("T-USE-44: timeout() of %s", (name) => {
		for (const value of [...NO_DURATIONS, undefined]) refusal(hooks()[name], "timeout", value);
		expect(() => hooks()[name].timeout(1)).not.toThrow();
	});

	it.each(HOOKS.filter((name) => name !== "DataSource.exec"))("T-USE-44: timeout(0) of %s", (name) => {
		expect(refusal(hooks()[name], "timeout", 0).message).toContain("use a value above 0");
	});

	it("T-USE-44: timeout(0) of exec() means no limit", () => {
		expect(() => hooks()["DataSource.exec"].timeout(0)).not.toThrow();
	});

	it.each(having("delay"))("T-USE-44: delay() of %s", (name) => {
		for (const value of NO_DURATIONS) {
			refusal(hooks()[name], "delay", value);
			refusal(hooks()[name], "delay", "slow", value);
		}
		for (const value of [0, 5, () => 5]) expect(() => call(hooks()[name], "delay", value)).not.toThrow();
	});
});

describe("retry()", () => {
	const retrying = () => {
		const { client, dataSource } = idleComponents();
		const context = { phase: "test", registerStep: () => {} };
		return {
			request: client.createStepBuilder(context).request("getItem", GET_ITEM),
			exec: dataSource.createStepBuilder(context).exec(async () => 1),
		};
	};
	const again = () => true;

	describe.each(["request", "exec"] as const)("of %s()", (name) => {
		it.each<[string, unknown[], string]>([
			["no predicate", [], "predicate"],
			["a text as predicate", ["x"], "predicate"],
			["the time limit NaN", [again, Number.NaN], "timeout"],
			["the time limit -5", [again, -5], "timeout"],
			["the time limit 0", [again, 0], "timeout"],
			['the time limit "5s"', [again, "5s"], "options"],
			["the option timeout: NaN", [again, { timeout: Number.NaN }], "options.timeout"],
			['the option timeout: "5s"', [again, { timeout: "5s" }], "options.timeout"],
			["the option timeout: 0", [again, { timeout: 0 }], "options.timeout"],
			["the option interval: -1", [again, { interval: -1 }], "options.interval"],
			["the option interval: NaN", [again, { interval: Number.NaN }], "options.interval"],
			["an unknown option", [again, { intervall: 5 }], "options.intervall"],
		])("T-USE-45: refuses %s", (_, args, argument) => {
			expect(refusal(retrying()[name], "retry", ...args).details.argument).toBe(argument);
		});

		it("T-USE-45: accepts the interval 0", () => {
			expect(() => call(retrying()[name], "retry", again, { interval: 0 })).not.toThrow();
		});
	});
});

describe("Functions", () => {
	it.each(HOOKS)("T-USE-46: assert() of %s", (name) => {
		for (const args of [[], [5], [null], ["text", undefined], ["text", 5]]) refusal(hooks()[name], "assert", ...args);
		expect(refusal(hooks()[name], "assert", "text").message).toMatch(/assert\("text", .*description comes first/);
	});

	it.each(["transform", "mockResponse", "mockEvent"])("T-USE-46: %s() of every hook that has it", (method) => {
		expect(having(method)).not.toEqual([]);
		for (const name of having(method)) {
			const target = method === "mockEvent" ? ["pong"] : [];
			for (const args of [[], [5], ["text"], ["text", undefined]]) {
				refusal(hooks()[name], method, ...target, ...args);
			}
		}
	});

	it("T-USE-46: mockEvent() without a handler", () => {
		refusal(hooks()["AsyncServer.onMessage"], "mockEvent", "t");
		refusal(hooks()["AsyncServer.onMessage"], "mockEvent");
	});

	it.each(having("proxy"))("T-USE-46: proxy() of %s", (name) => {
		refusal(hooks()[name], "proxy", 5);
		refusal(hooks()[name], "proxy", "text", 5);
		expect(() => call(hooks()[name], "proxy")).not.toThrow();
	});

	it.each(having("validate"))("T-USE-47: validate() of %s", (name) => {
		for (const schema of [5, {}, { parse: 5 }, null]) refusal(hooks()[name], "validate", schema);
		expect(() => call(hooks()[name], "validate", z.object({}))).not.toThrow();
	});
});

describe("strictOrder", () => {
	const G = GET_ITEM;
	const waits: Array<[keyof ReturnType<typeof idleComponents>, string, unknown[], object]> = [
		["server", "waitRequest", ["getItem"], G],
		["client", "waitResponse", ["getItem"], {}],
		["asyncClient", "waitEvent", ["pong"], {}],
		["asyncClient", "waitDisconnect", [], {}],
		["asyncServer", "waitMessage", ["ping"], {}],
		["asyncServer", "waitEvent", ["pong"], {}],
		["asyncServer", "waitConnection", ["link"], {}],
		["asyncServer", "waitDisconnect", ["link"], {}],
		["subscriber", "waitMessage", ["orders"], {}],
		["subscriber", "waitMessageFrom", [["orders"]], {}],
	];
	const steps = (name: keyof ReturnType<typeof idleComponents>) => {
		const context = { phase: "test", registerStep: (_: Step) => {} };
		const builder = idleComponents()[name].createStepBuilder(context);
		if ("request" in builder) call(builder, "request", "getItem", G);
		return builder;
	};

	it.each(waits)("T-FC-06: %s.%s() takes only true or false", (name, method, args, options) => {
		for (const strictOrder of [true, false, undefined]) {
			expect(() => call(steps(name), method, ...args, { ...options, strictOrder })).not.toThrow();
		}
		for (const strictOrder of ["yes", 1, null]) {
			const { details } = refusal(steps(name), method, ...args, { ...options, strictOrder });
			expect(details).toMatchObject({ argument: "options.strictOrder", expected: "true or false" });
		}
	});

	it.each<[keyof ReturnType<typeof idleComponents>, string, unknown[], object]>([
		["server", "onRequest", ["getItem"], G],
		["server", "onResponse", ["getItem"], G],
		["asyncClient", "onEvent", ["pong"], {}],
		["asyncServer", "onMessage", ["ping"], {}],
		["asyncServer", "onConnection", ["link"], {}],
		["subscriber", "onMessage", ["orders"], {}],
	])("T-FC-06: %s.%s() refuses it", (name, method, args, options) => {
		const { details } = refusal(steps(name), method, ...args, { ...options, strictOrder: true });
		expect(details.argument).toBe("options.strictOrder");
	});
});

describe("Handlers after an answer", () => {
	const answers: Array<[HookName, string, unknown[]]> = [
		["Server.onRequest", "mockResponse", [() => ({ code: 200, body: { n: 1 } })]],
		["AsyncServer.onMessage", "mockEvent", ["pong", () => ({ n: 1 })]],
		["Server.onRequest", "drop", []],
		["AsyncServer.onMessage", "drop", []],
		["Subscriber.onMessage", "drop", []],
	];
	const handlers: Record<string, unknown[]> = {
		assert: [() => true],
		transform: [(value: unknown) => value],
		delay: [5],
		proxy: [],
		drop: [],
		mockResponse: [() => ({ code: 200, body: { n: 2 } })],
		mockEvent: ["pong", () => ({ n: 2 })],
		validate: [],
	};

	it.each(answers)("T-USE-48: refuses every handler of %s after %s()", (name, answer, args) => {
		const later = Object.entries(handlers).filter(([method]) => method in hooks()[name]);
		expect(later.length).toBeGreaterThan(2);
		for (const [method, methodArgs] of later) {
			const hook = hooks()[name];
			call(hook, answer, ...args);
			const error = failure(() => call(hook, method, ...methodArgs));
			expect(error).toMatchObject({ code: "ERR_HANDLER_AFTER_ANSWER", details: { handler: method, answer } });
			expect(error.message).toContain(`put ${method}() before ${answer}()`);
		}
	});

	it.each(answers)("T-USE-48: allows timeout() of %s after %s()", (name, answer, args) => {
		const hook = hooks()[name];
		call(hook, answer, ...args);
		expect(() => hook.timeout(5)).not.toThrow();
	});
});

describe("Long tests", () => {
	it("T-USE-81: runs 10,000 steps, and 1000 handlers of one hook", async () => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		let handled = 0;

		const result = await new TestScenario({ name: "Long", components: [store] }).run(
			testCase("steps", (test) => {
				const db = test.use(store);
				for (let i = 1; i < 10_000; i++) db.exec(async () => i);
				const hook = db.exec(async () => 1);
				for (let i = 0; i < 1000; i++) hook.assert(() => ++handled);
			})
		);

		expect(result.passed, result.error).toBe(true);
		expect(result.testCases[0].steps).toHaveLength(10_000);
		expect(handled).toBe(1000);
	});
});
