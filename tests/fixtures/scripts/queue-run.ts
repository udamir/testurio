/**
 * Runs one scenario with RabbitMQ or Redis one or more times, and prints what came out and how long the
 * process lives on after that.
 */

import { once } from "node:events";
import { connect } from "node:net";
import { inspect } from "node:util";
import { RabbitMQAdapter, type RabbitMQAdapterConfig } from "@testurio/adapter-rabbitmq";
import {
	RedisAdapter,
	type RedisAdapterConfig,
	RedisPubSubAdapter,
	type RedisPubSubAdapterConfig,
} from "@testurio/adapter-redis";
import { DataSource, Publisher, Subscriber, scenario, type TestCaseBuilder, testCase } from "testurio";
import type { Component } from "testurio/internal";
import { Probe } from "../../helpers/probe-component";

export type QueueRunInput = {
	runs?: number;
	/** A connection to it makes the broker go away. It ends when that is done. */
	troublePort?: number;
} & (
	| { type: "rabbitmq"; config: RabbitMQAdapterConfig }
	| { type: "redis-pubsub"; config: RedisPubSubAdapterConfig }
	| { type: "redis-data"; config: RedisAdapterConfig }
);

export interface QueueRunOutput {
	passed: boolean[];
	/** Of the first run */
	error?: string;
	code?: string;
	/** Everything that a runner could print of the results */
	inspected: string;
	/** Of all runs (ms) */
	elapsed: number;
	/** From the end of the last run to the end of the process (ms) */
	lag: number;
}

const input: QueueRunInput = JSON.parse(process.argv[2]);
const TOPIC = "queue-run";

/** The components, and steps that use the connection */
function createComponents(): { components: Component[]; use: (test: TestCaseBuilder, limit: number) => void } {
	if (input.type === "redis-data") {
		const cache = new DataSource("cache", { adapter: new RedisAdapter(input.config) });
		return {
			components: [cache],
			use: (test, limit) =>
				void test
					.use(cache)
					.exec("ping", (client) => client.ping())
					.timeout(limit),
		};
	}
	const adapter = input.type === "rabbitmq" ? new RabbitMQAdapter(input.config) : new RedisPubSubAdapter(input.config);
	const publisher = new Publisher("pub", { adapter });
	const subscriber = new Subscriber("sub", { adapter });
	return {
		components: [publisher, subscriber],
		use: (test, limit) => {
			test.use(publisher).publish(TOPIC, { n: 1 });
			test.use(subscriber).waitMessage(TOPIC).timeout(limit);
		},
	};
}

async function main(): Promise<void> {
	const { components, use } = createComponents();
	const start = performance.now();
	const results = [];
	for (let run = 0; run < (input.runs ?? 1); run++) {
		results.push(
			await scenario({ name: "broker", components, timeout: 3000 }).run(
				testCase("round trip", (test) => {
					use(test, 2000);
					const { troublePort } = input;
					if (troublePort === undefined) return;
					test.use(new Probe("network")).run("make trouble", async () => {
						await once(connect(troublePort, "127.0.0.1").resume(), "close");
					});
					use(test, 1000);
				})
			)
		);
	}
	const end = performance.now();
	const [{ testCases }] = results;
	const output: Omit<QueueRunOutput, "lag"> = {
		passed: results.map(({ passed }) => passed),
		error: testCases[0].error,
		code: testCases[0].failure?.code,
		inspected: inspect(results, { depth: 12, showHidden: true }),
		elapsed: end - start,
	};
	process.once("exit", () => {
		console.log(JSON.stringify({ ...output, lag: performance.now() - end }));
	});
}

void main();
