/**
 * Subscriber and Publisher: who gets a message, and what is told when the broker does not play along.
 */

import { Publisher, Subscriber, scenario, type TestCaseBuilder, type TesturioError, testCase } from "testurio";
import type { Component, Step } from "testurio/internal";
import { describe, expect, it, vi } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { createFakeMQAdapter, type FakeMQAdapterOptions } from "../mocks/fakeMQAdapter";

function queue(options?: FakeMQAdapterOptions) {
	const adapter = createFakeMQAdapter(undefined, options);
	const publisher = new Publisher("pub", { adapter });
	const subscriber = new Subscriber("sub", { adapter });
	const run = (build: (test: TestCaseBuilder) => void, components: Component[] = [publisher, subscriber]) =>
		scenario({ name: "Queue", components }).run(testCase("t", build));
	return { adapter, publisher, subscriber, run };
}

/** Steps of one test case, to call the component itself */
function stepsOf(
	subscriber: Subscriber,
	testCaseId: string,
	build: (sub: ReturnType<Subscriber["createStepBuilder"]>) => void
) {
	const steps: Step[] = [];
	build(subscriber.createStepBuilder({ phase: "test", testCaseId, registerStep: (step) => steps.push(step) }));
	return steps;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("Hooks and waits of a Subscriber", () => {
	it.each(["hook first", "wait first"])("T-MQ-05: both see a message, %s", async (order) => {
		const { publisher, subscriber, run } = queue();
		const hook = vi.fn();
		const wait = vi.fn();
		const result = await run((test) => {
			const sub = test.use(subscriber);
			test.use(publisher).publish("orders", { n: 1 });
			if (order === "hook first") sub.onMessage("orders").assert(hook);
			sub.waitMessage("orders").timeout(500).assert(wait);
			if (order === "wait first") sub.onMessage("orders").assert(hook);
		});
		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.warnings).toEqual([]);
		expect(result.testCases[0].warnings).toEqual([]);
		expect(hook).toHaveBeenCalledTimes(1);
		expect(wait).toHaveBeenCalledTimes(1);
	});

	it("T-MQ-05: two hooks and a wait for several topics get the original message", async () => {
		const { publisher, subscriber, run } = queue();
		const seen: unknown[] = [];
		const result = await run(
			(test) => {
				const sub = test.use(subscriber);
				sub
					.onMessage("a")
					.transform(() => "changed")
					.assert((value) => seen.push(value));
				sub.onMessage("a").assert(({ payload }) => seen.push(payload));
				sub
					.waitMessageFrom(["a", "b"])
					.timeout(500)
					.assert(({ payload }) => seen.push(payload));
				sub
					.waitMessageFrom(["a", "b"])
					.timeout(500)
					.assert(({ payload }) => seen.push(payload));
			},
			[publisher, subscriber]
		);
		expect(result.passed).toBe(false);
		expect(errorOf(result)).toContain('Subscriber "sub" waited for message "a, b"');

		const second = await run((test) => {
			const sub = test.use(subscriber);
			sub
				.onMessage("a")
				.transform(() => "changed")
				.assert((value) => seen.push(value));
			sub.onMessage("a").assert(({ payload }) => seen.push(payload));
			test.use(publisher).publish("a", 1);
			test.use(publisher).publish("b", 2);
			sub
				.waitMessageFrom(["a", "b"])
				.timeout(500)
				.assert(({ payload }) => seen.push(payload));
			sub
				.waitMessageFrom(["a", "b"])
				.timeout(500)
				.assert(({ payload }) => seen.push(payload));
		});
		expect(second.passed, errorOf(second)).toBe(true);
		expect([...seen].sort()).toEqual([1, 1, 2, "changed"]);
	});

	it("T-MQ-05: a slow hook does not hold up the wait", async () => {
		const { publisher, subscriber, run } = queue();
		const result = await run((test) => {
			test
				.use(subscriber)
				.onMessage("a")
				.assert(() => sleep(300));
			test.use(publisher).publish("a", 1);
			test.use(subscriber).waitMessage("a").timeout(100);
		});
		expect(result.passed, errorOf(result)).toBe(true);
	});

	it("T-MQ-29: drop() ends its chain and the wait passes", async () => {
		const { publisher, subscriber, run } = queue();
		const before = vi.fn();
		const after = vi.fn();
		const other = vi.fn();
		const result = await run((test) => {
			const sub = test.use(subscriber);
			test.use(publisher).publish("a", 1);
			sub.onMessage("a").drop();
			sub.onMessage("a").assert(other);
			const wait = sub.waitMessage("a").timeout(500).assert(before).drop();
			expect(() => wait.assert(after)).toThrow(expect.objectContaining({ code: "ERR_HANDLER_AFTER_ANSWER" }));
		});
		expect(result.passed, errorOf(result)).toBe(true);
		expect(before).toHaveBeenCalledTimes(1);
		expect(other).toHaveBeenCalledTimes(1);
	});

	it("T-MQ-31: a message that comes before its wait step counts for the hook and for the wait", async () => {
		const { publisher, subscriber, run } = queue();
		const hook = vi.fn();
		const result = await run((test) => {
			test.use(subscriber).onMessage("a").assert(hook);
			// Its receiver has it before publish() resolves
			test.use(publisher).publish("a", 1);
			test.use(publisher).publish("b", 1);
			test.use(subscriber).waitMessage("a").timeout(100);
		});
		expect(result.passed, errorOf(result)).toBe(true);
		expect(hook).toHaveBeenCalledTimes(1);
	});

	it("tells about a hook that got nothing and about a topic without a hook", async () => {
		const { publisher, subscriber, run } = queue();
		const result = await run((test) => {
			test.use(subscriber).onMessage("a");
			test.use(subscriber).subscribe("b");
			test.use(publisher).publish("b", 1);
			test.use(publisher).publish("b", 2);
		});
		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.testCases[0].warnings.map(({ code }) => code)).toEqual([
			"WARN_UNUSED_HOOK",
			"WARN_UNEXPECTED_MESSAGE",
		]);
		expect(result.testCases[0].warnings[1].message).toBe('Subscriber "sub": 2 unexpected message "b".');
	});
});

describe("Life cycle of a Subscriber", () => {
	it("T-MQ-10: works again after a stop", async () => {
		const { adapter, publisher, subscriber } = queue();
		await publisher.start();
		for (const id of ["one", "two"]) {
			await subscriber.start();
			const [wait] = stepsOf(subscriber, id, (sub) => sub.waitMessage("a").timeout(200));
			await subscriber.registerHook(wait);
			await subscriber.afterHooksRegistered(id);
			adapter.broker.publish("a", { topic: "a", payload: id, timestamp: 0 });
			await subscriber.executeStep(wait);
			await subscriber.clearHooks(id);
			await subscriber.stop();
		}
		expect(adapter.getSubscriberAdapters().map(({ isConnected }) => isConnected)).toEqual([false, false]);
		await publisher.stop();
	});

	it("T-MQ-11: hooks registered at the same time share one adapter", async () => {
		const { adapter, subscriber } = queue({ operationDelay: 30 });
		await subscriber.start();
		const steps = stepsOf(subscriber, "tc", (sub) => {
			sub.subscribe("a");
			sub.subscribe("b");
		});
		await Promise.all(steps.map((step) => subscriber.executeStep(step)));
		expect(adapter.getSubscriberAdapters()).toHaveLength(1);
		expect(adapter.getSubscriberAdapters()[0].getSubscribedTopics()).toEqual(["a", "b"]);
		await subscriber.stop();
	});

	it("T-MQ-11: an adapter that is ready after the end of its test case is closed", async () => {
		const { adapter, subscriber } = queue({ operationDelay: 30 });
		await subscriber.start();
		const [step] = stepsOf(subscriber, "tc", (sub) => sub.subscribe("a"));
		const work = subscriber.executeStep(step).catch(() => {});
		await subscriber.clearHooks("tc");
		await work;
		expect(adapter.getSubscriberAdapters().map(({ isConnected }) => isConnected)).toEqual([false]);
		await subscriber.stop();
	});
});

describe("Errors of the broker", () => {
	it("T-MQ-26: a publisher that cannot connect", async () => {
		const { publisher, run } = queue({ failOnConnect: true });
		const result = await run((test) => test.use(publisher).publish("a", 1), [publisher]);
		expect(result.passed).toBe(false);
		expect(result.testCases[0].failure?.code).toBe("ERR_COMPONENT_START");
		expect(errorOf(result)).toContain('Publisher "pub" could not start: Connection failed.');
	});

	it.each<[string, FakeMQAdapterOptions, string]>([
		["createSubscriber() rejects", { failOnConnect: true }, "Connection failed"],
		["subscribe() rejects", { failOnSubscribe: true }, "Subscription refused"],
	])("T-MQ-26: %s", async (_, options, reason) => {
		const { subscriber, run } = queue(options);
		const result = await run((test) => test.use(subscriber).waitMessageFrom(["a", "b"]), [subscriber]);
		const { failure } = result.testCases[0];
		expect(failure?.code).toBe("ERR_SUBSCRIBE");
		expect((failure?.error as TesturioError).details).toMatchObject({ component: "sub", topics: ["a", "b"] });
		expect((failure?.error as TesturioError).cause).toMatchObject({ message: reason });
		expect(errorOf(result)).toContain(`Subscriber "sub" could not subscribe to a, b: ${reason}.`);
	});

	it("T-MQ-26: publish() rejects", async () => {
		const { publisher, run } = queue({ failOnPublish: true });
		const result = await run((test) => test.use(publisher).publish("a", 1));
		const { failure } = result.testCases[0];
		expect(failure?.code).toBe("ERR_PUBLISH");
		expect((failure?.error as TesturioError).details).toMatchObject({ component: "pub", topic: "a" });
		expect(errorOf(result)).toContain('Publisher "pub": publishing to "a" failed: Publish failed.');
	});

	it("T-MQ-26: an ending of the connection fails the wait at once, and a later one at its step", async () => {
		const { adapter, publisher, subscriber, run } = queue();
		const started = performance.now();
		const result = await run((test) => {
			test.use(publisher).publish("b", 1);
			setTimeout(() => adapter.getSubscriberAdapters()[0].simulateDisconnect(), 20);
			// Has its message already
			test.use(subscriber).waitMessage("b");
			test.use(subscriber).waitMessage("a").timeout(5000);
		});
		expect(performance.now() - started).toBeLessThan(1000);
		const { failure } = result.testCases[0];
		expect(failure).toMatchObject({ code: "ERR_CONNECTION_CLOSED", step: 3 });
		expect((failure?.error as TesturioError).details).toMatchObject({
			component: "sub",
			awaited: 'message "a"',
			arrived: '"b" (1)',
		});
	});

	it("T-MQ-26: a reconnect that the adapter makes to subscribe is no lost connection", async () => {
		const { publisher, subscriber, run } = queue({ reconnectOnSubscribe: true });
		const result = await run((test) => {
			test.use(subscriber).subscribe("c");
			test.use(publisher).publish("a", 1);
			test.use(subscriber).waitMessage("a").timeout(200);
		});
		expect(result.passed, errorOf(result)).toBe(true);
	});

	it("T-MQ-26: a connection lost while the adapter subscribes fails the waits", async () => {
		const { adapter, subscriber } = queue({ reconnectOnSubscribe: true, failOnSubscribe: true });
		await subscriber.start();
		const [wait, subscribe] = stepsOf(subscriber, "tc", (sub) => {
			sub.waitMessage("a").timeout(5000);
			sub.subscribe("b");
		});
		await subscriber.registerHook(wait);
		const waiting = expect(subscriber.executeStep(wait)).rejects.toMatchObject({ code: "ERR_CONNECTION_CLOSED" });
		await expect(subscriber.executeStep(subscribe)).rejects.toMatchObject({ code: "ERR_SUBSCRIBE" });
		await waiting;
		expect(adapter.getSubscriberAdapters()).toHaveLength(1);
		await subscriber.stop();
	});

	it("T-MQ-30: a subscription that is never confirmed ends with its own limit", async () => {
		const { adapter } = queue({ hangOnSubscribe: true });
		const subscriber = new Subscriber("sub", { adapter, autoSubscribe: false });
		const result = await scenario({ name: "s", components: [subscriber] }).run(
			testCase("t", (test) => test.use(subscriber).subscribe("a").timeout(100))
		);
		expect(result.testCases[0].failure?.code).toBe("ERR_SUBSCRIBE");
		expect(errorOf(result)).toContain('Subscriber "sub" could not subscribe to a: no confirmation within 100 ms.');
	});

	it("warns when a message reached nobody, if the adapter knows it", async () => {
		const { publisher, run } = queue({ receivers: 0 });
		const result = await run((test) => {
			test.use(publisher).publish("a", 1);
			test.use(publisher).publishBatch("b", [{ payload: 1 }]);
		});
		expect(result.testCases[0].warnings.map(({ message }) => message)).toEqual([
			'Publisher "pub": publish("a") reached nobody.',
			'Publisher "pub": publishBatch("b") reached nobody.',
		]);
	});
});
