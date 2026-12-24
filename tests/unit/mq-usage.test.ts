/**
 * Wrong use of Publisher and Subscriber.
 */

import { Publisher, Subscriber, scenario, TestScenario, type TesturioError, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { createFakeMQAdapter, type FakeBatchMessage } from "../mocks/fakeMQAdapter";

function thrownBy(call: () => unknown): TesturioError {
	try {
		call();
	} catch (error) {
		return error as TesturioError;
	}
	throw new Error("nothing was thrown");
}

describe("Wrong use of message queue components", () => {
	const adapter = createFakeMQAdapter();
	const context = { phase: "test", registerStep: () => {} };
	const publisher = new Publisher("pub", { adapter });
	const subscriber = new Subscriber("sub", { adapter });

	it.each([
		["publish", [undefined], "topic"],
		["publish", [""], "topic"],
		["waitMessage", [5], "topic"],
		["waitMessageFrom", [[]], "topics"],
		["waitMessageFrom", [["a", ""]], "topics[1]"],
		["onMessage", [[]], "topic"],
		["subscribe", [[]], "topic"],
		["subscribe", [["a", 1]], "topic[1]"],
		["unsubscribe", [[]], "topic"],
		["publishBatch", ["t", {}], "messages"],
		["publishBatch", ["t"], "messages"],
	])("T-USE-58: %s(%j) is refused at the call", (method, args, argument) => {
		const owner = method.startsWith("publish") ? publisher : subscriber;
		const steps: object = owner.createStepBuilder(context);
		const error = thrownBy(() => Reflect.get(steps, method).apply(steps, args));
		expect(error.code).toBe("ERR_INVALID_ARGUMENT");
		expect(error.details).toMatchObject({ method, argument });
	});

	it("T-USE-58: an empty batch sends nothing, and a factory has to return a list", async () => {
		const queue = createFakeMQAdapter(undefined, { failOnPublish: true });
		const pub = new Publisher("pub", { adapter: queue });
		const run = (messages: () => FakeBatchMessage[]) =>
			scenario({ name: "s", components: [pub] }).run(
				testCase("t", (test) => {
					test.use(pub).publishBatch("t", []);
					test.use(pub).publishBatch("t", messages);
				})
			);
		const empty = await run(() => []);
		expect(empty.passed, errorOf(empty)).toBe(true);

		const wrong = await run(() => ({}) as FakeBatchMessage[]);
		expect(wrong.testCases[0].failure).toMatchObject({ code: "ERR_INVALID_ARGUMENT", step: 2 });
	});

	it.each([
		["onMessage", (sub) => sub.onMessage("a"), "a"],
		["waitMessage", (sub) => sub.waitMessage("a"), "a"],
		["waitMessageFrom", (sub) => sub.waitMessageFrom(["a", "b"]), "a, b"],
		["subscribe", (sub) => sub.subscribe("a"), "a"],
		["unsubscribe", (sub) => sub.unsubscribe(), undefined],
	] satisfies Array<
		[string, (sub: ReturnType<Subscriber["createStepBuilder"]>) => unknown, string | undefined]
	>)("T-USE-59: %s() is refused in init() and stop() at the call", async (method, call, topic) => {
		for (const phase of ["init", "stop"] as const) {
			const sub = new Subscriber("sub", { adapter: createFakeMQAdapter() });
			let error: TesturioError | undefined;
			const run = new TestScenario({ name: "s", components: [sub] });
			run[phase]((test) => {
				const steps = test.use(sub);
				error = thrownBy(() => call(steps));
			});
			const result = await run.run(testCase("t", (test) => test.use(sub).subscribe("x")));
			expect(result.passed, result.error).toBe(true);
			expect(error?.code).toBe("ERR_HOOK_OUTSIDE_TEST_CASE");
			expect(error?.details).toEqual({ component: "sub", method, phase, ...(topic && { topic }) });
		}
	});

	it("T-USE-59: before() and after() may use hooks and waits", async () => {
		const queue = createFakeMQAdapter();
		const [pub, sub] = [new Publisher("pub", { adapter: queue }), new Subscriber("sub", { adapter: queue })];
		const result = await scenario({ name: "s", components: [pub, sub] }).run(
			testCase("t", (test) => test.use(pub).publish("a", 1))
				.before((test) => test.use(sub).onMessage("a"))
				.after((test) => test.use(sub).waitMessage("a").timeout(500))
		);
		expect(result.passed, errorOf(result)).toBe(true);
	});
});
