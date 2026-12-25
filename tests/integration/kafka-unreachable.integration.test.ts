/**
 * Kafka that is not there.
 */

import { KafkaAdapter, type KafkaAdapterConfig } from "@testurio/adapter-kafka";
import { Publisher, Subscriber, scenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { runScript } from "../helpers/run-script";

const sasl = { mechanism: "plain", username: "user", password: "s3cret-kafka" } as const;

describe("Kafka on a closed port", () => {
	it.each<[string, Partial<KafkaAdapterConfig>]>([
		["without retries", { kafkaOptions: { retry: { retries: 0 } } }],
		["with the default options", {}],
	])("T-MQ-28: ends within 5 s with the address, %s", async (_, options) => {
		const broker = `127.0.0.1:${await getFreePort()}`;
		const config: KafkaAdapterConfig = { brokers: [broker], ssl: false, sasl, ...options };
		const publisher = new Publisher("pub", { adapter: new KafkaAdapter(config) });
		const subscriber = new Subscriber("sub", { adapter: new KafkaAdapter(config) });
		const start = performance.now();

		const publishing = await scenario({ name: "publisher", components: [publisher] }).run(
			testCase("t", (test) => test.use(publisher).publish("a", {}))
		);
		const subscribing = await scenario({ name: "subscriber", components: [subscriber] }).run(
			testCase("t", (test) => test.use(subscriber).waitMessage("a"))
		);

		expect(performance.now() - start).toBeLessThan(5000);
		expect(publishing.error ?? errorOf(publishing)).toContain(`Publisher "pub" could not start on ${broker}: `);
		expect(subscribing.testCases[0].failure).toMatchObject({ code: "ERR_SUBSCRIBE" });
		expect(errorOf(subscribing)).toContain('Subscriber "sub" could not subscribe to a');
		for (const text of [JSON.stringify(publishing), JSON.stringify(subscribing)]) {
			expect(text).toContain(broker);
			expect(text).toContain("ECONNREFUSED");
			expect(text).not.toContain("s3cret");
		}
		expectCleanEnd(publisher, subscriber);
	});

	it("T-MQ-28: lets the process end", async () => {
		const broker = `127.0.0.1:${await getFreePort()}`;
		const { stdout } = await runScript("kafka-exit", [broker, "a", "client", "0"]);
		const { results, took, lag } = JSON.parse(stdout);
		expect(results).toEqual([
			{ passed: false, error: expect.stringContaining(broker) },
			{ passed: false, error: expect.stringContaining(broker) },
		]);
		expect(took).toBeLessThan(5000);
		expect(lag).toBeLessThan(2000);
	});
});
