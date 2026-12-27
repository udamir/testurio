/**
 * A schema of a topic describes the payload, not the message around it.
 */

import { Publisher, Subscriber, scenario, type TestCaseBuilder, type TesturioError, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { errorOf } from "../helpers/clean-end";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

const schema = {
	orders: z.object({ id: z.number(), note: z.string().default("none") }),
	refunds: z.object({ refund: z.string() }),
};
const VALID = { id: 1 };
const INVALID = { id: "secret-free text" };

function queue() {
	const adapter = createFakeMQAdapter();
	const typed = new Publisher("pub", { adapter, schema });
	/** Sends what it likes */
	const raw = new Publisher("raw", { adapter });
	const subscriber = new Subscriber("sub", { adapter, schema });
	const run = (build: (test: TestCaseBuilder) => void) =>
		scenario({ name: "Schema", components: [typed, raw, subscriber] }).run(testCase("t", build));
	return { adapter, typed, raw, subscriber, run };
}

describe("Schema of a topic", () => {
	it("T-MQ-01: accepts valid messages of publish() and publishBatch() with key and headers", async () => {
		const { typed, subscriber, run } = queue();
		const seen: unknown[] = [];

		const result = await run((test) => {
			const options = { key: "k", headers: { h: "1" } };
			test.use(subscriber).onMessage("orders");
			test.use(typed).publish("orders", { id: 1, note: "a" }, options);
			test.use(typed).publishBatch("orders", [{ payload: { id: 2, note: "b" }, ...options }]);
			for (const id of [1, 2]) {
				test
					.use(subscriber)
					.waitMessage("orders")
					.assert((message) => {
						seen.push([message.payload.id, message.key, message.headers]);
						return message.payload.id === id;
					});
			}
		});

		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual([
			[1, "k", { h: "1" }],
			[2, "k", { h: "1" }],
		]);
	});

	it("T-MQ-01: an invalid message fails the open wait of its topic at once", async () => {
		const { raw, subscriber, run } = queue();
		const started = performance.now();

		const result = await run((test) => {
			test.use(raw).publish("orders", INVALID);
			test.use(subscriber).waitMessage("orders").timeout(5000);
		});

		expect(performance.now() - started).toBeLessThan(1000);
		const { failure, steps } = result.testCases[0];
		expect(failure).toMatchObject({ status: "failed", code: "ERR_VALIDATION", step: 2, component: "sub" });
		expect((failure?.error as TesturioError).details).toMatchObject({
			kind: "Auto-validation",
			component: "sub",
			componentType: "Subscriber",
			operation: "orders",
			direction: "subscribe",
		});
		expect(steps[1].error).toContain(
			'Auto-validation failed: subscribe "orders" of Subscriber "sub" does not match its schema.'
		);
		expect(steps[1].error).toContain("id: ");
		// Told once
		expect(errorOf(result).split("Auto-validation failed")).toHaveLength(2);
	});

	it("T-MQ-01: an invalid message is reported when no wait is open", async () => {
		const { raw, subscriber, run } = queue();
		let calls = 0;

		const result = await run((test) => {
			test
				.use(subscriber)
				.onMessage("orders")
				.assert(() => ++calls);
			test.use(raw).publish("orders", INVALID);
		});

		expect(calls).toBe(0);
		expect(result.testCases[0].failure?.code).toBe("ERR_VALIDATION");
	});

	it("T-MQ-01: an invalid message leaves the waits of other topics alone", async () => {
		const { adapter, raw, run } = queue();
		const other = new Subscriber("other", { adapter, schema, validation: { validateMessages: false } });

		const result = await run((test) => {
			test.use(raw).publish("orders", INVALID);
			test.use(raw).publish("refunds", { refund: "r" });
			test.use(other).waitMessage("refunds").timeout(500);
			test.use(other).waitMessage("orders").timeout(500);
		});

		expect(result.passed, errorOf(result)).toBe(true);
	});

	it("T-MQ-01: publish() and publishBatch() refuse invalid payloads and send nothing", async () => {
		const { adapter, typed, run } = queue();
		const invalid = INVALID as unknown as { id: number; note: string };

		const single = await run((test) => test.use(typed).publish("orders", invalid));
		expect(single.testCases[0].failure?.code).toBe("ERR_VALIDATION");

		const batch = await run((test) =>
			test.use(typed).publishBatch("orders", [{ payload: { ...VALID, note: "a" }, key: "k" }, { payload: invalid }])
		);
		const { failure } = batch.testCases[0];
		expect(failure?.code).toBe("ERR_VALIDATION");
		expect((failure?.error as TesturioError).details).toMatchObject({ entry: 1, direction: "publish" });
		expect(errorOf(batch)).toContain(
			'Auto-validation of messages[1] failed: publish "orders" of Publisher "pub" does not match its schema.'
		);
		expect(adapter.broker.getMessages("orders")).toEqual([]);
	});

	it("T-MQ-01: validate() checks the payload with the schema of the topic that the message has", async () => {
		const { adapter, raw, run } = queue();
		const subscriber = new Subscriber("own", { adapter, schema, validation: { validateMessages: false } });
		const payloads: unknown[] = [];

		const result = await run((test) => {
			test.use(raw).publish("refunds", { refund: "r" });
			test.use(raw).publish("orders", VALID, { key: "k" });
			for (let i = 0; i < 2; i++) {
				test
					.use(subscriber)
					.waitMessageFrom(["orders", "refunds"])
					.validate()
					.assert(({ payload, key }) => payloads.push([payload, key]));
			}
		});

		expect(result.passed, errorOf(result)).toBe(true);
		expect(payloads).toEqual([
			[{ refund: "r" }, undefined],
			[{ id: 1, note: "none" }, "k"],
		]);
	});

	it("T-MQ-01: a topic with the name of a built-in property has no schema", async () => {
		const { adapter, run } = queue();
		const [publisher, subscriber] = [
			new Publisher("p", { adapter, schema: {} }),
			new Subscriber("s", { adapter, schema: {} }),
		];
		const result = await run((test) => {
			test.use(publisher as Publisher).publish("constructor", 1);
			test
				.use(subscriber as Subscriber)
				.waitMessage("constructor")
				.timeout(500);
		});
		expect(result.passed, errorOf(result)).toBe(true);
	});
});
