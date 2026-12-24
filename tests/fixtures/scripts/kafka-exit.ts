/**
 * Runs one scenario with Kafka twice, and prints how long the process lives on after the last run.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { Publisher, Subscriber, scenario, testCase } from "testurio";

const [brokers, topic, clientId, retries] = process.argv.slice(2);
const adapter = new KafkaAdapter({
	brokers: [brokers],
	clientId,
	testMode: true,
	...(retries && { kafkaOptions: { retry: { retries: Number(retries) } } }),
});
const publisher = new Publisher("pub", { adapter });
const subscriber = new Subscriber("sub", { adapter });
const target = scenario({ name: "exit", components: [publisher, subscriber] });

const start = performance.now();
const results: Array<{ passed: boolean; error?: string }> = [];
for (let run = 1; run <= 2; run++) {
	const result = await target.run(
		testCase("t", (test) => {
			test.use(publisher).publish(topic, { run });
			test
				.use(subscriber)
				.waitMessage(topic)
				.timeout(10_000)
				.assert(({ payload }) => (payload as { run: number }).run === run);
		})
	);
	results.push({ passed: result.passed, error: result.error });
}
await adapter.dispose();
const end = performance.now();
process.once("exit", () => {
	console.log(JSON.stringify({ results, took: end - start, lag: performance.now() - end }));
});
