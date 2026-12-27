/**
 * A message that comes twice although a test case waits for it once.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import {
	type DefaultTopics,
	Publisher,
	Subscriber,
	type SubscriberStepBuilder,
	type TestCaseBuilder,
	type TestCaseResult,
	type TestScenarioConfig,
} from "testurio";
import { describe, expect, it } from "vitest";
import {
	createTopics,
	getKafkaConfig,
	getRabbitMQConfig,
	getRedisConfig,
	isKafkaAvailable,
	isRabbitMQAvailable,
	isRedisAvailable,
} from "../containers";
import { uniq } from "../helpers/rabbit-client";
import { act, runCase, runCases } from "../helpers/run-case";
import { PatternQueue } from "../mocks/patternQueue";

const UNEXPECTED = "WARN_UNEXPECTED_MESSAGE";
const ORDER = { id: 1 };

type Sub = SubscriberStepBuilder<DefaultTopics, PatternQueue>;
type Send = (topic?: string, payload?: unknown) => void;

async function runWith(
	build: (sub: Sub, send: Send, test: TestCaseBuilder) => void,
	config?: Partial<TestScenarioConfig>
): Promise<TestCaseResult> {
	const adapter = new PatternQueue("topic");
	const subscriber = new Subscriber("sub", { adapter });
	return runCase(
		[subscriber],
		(test) => {
			const send: Send = (topic = "orders", payload = ORDER) => act(test, () => adapter.send(topic, payload));
			build(test.use(subscriber), send, test);
		},
		config
	);
}

const textsOf = ({ warnings }: TestCaseResult) => warnings.map(({ code, message }) => [code, message]);
const doubled = (label: string, topic = "orders", count = 1) => [
	[
		UNEXPECTED,
		`Subscriber "sub": ${count} unexpected message "${topic}".\n  Nearest hook: ${label}, which has its message already`,
	],
];

describe("T-FC-20: a second message for a wait step", () => {
	it("after the wait has ended", async () => {
		const result = await runWith((sub, send) => {
			send();
			sub.waitMessage("orders");
			send();
			send();
		});
		expect(result.passed, result.error).toBe(true);
		expect(textsOf(result)).toEqual(doubled('waitMessage("orders")', "orders", 2));
	});

	it("before the wait has begun", async () => {
		const result = await runWith((sub, send) => {
			send();
			send();
			sub.waitMessage("orders");
		});
		expect(textsOf(result)).toEqual(doubled('waitMessage("orders")'));
	});

	it("while a wait for something else runs", async () => {
		const result = await runWith((sub, send, test) => {
			send();
			sub.waitMessage("orders");
			act(test, () => {});
			send();
			send("bills");
			sub.waitMessage("bills");
		});
		expect(textsOf(result)).toEqual(doubled('waitMessage("orders")'));
	});

	it("with a matcher that accepts both", async () => {
		const result = await runWith((sub, send) => {
			for (const id of [1, 2, 1]) send("orders", { id });
			sub.waitMessage("orders", { matcher: ({ payload }) => Object(payload).id === 1 });
		});
		expect(textsOf(result)).toEqual(doubled('waitMessage("orders")'));
	});

	it("T-FC-23: failOnWarnings makes it a failure", async () => {
		const result = await runWith(
			(sub, send) => {
				send();
				send();
				sub.waitMessage("orders");
			},
			{ failOnWarnings: true }
		);
		expect(result).toMatchObject({ passed: false, failure: { code: UNEXPECTED } });
	});
});

describe("T-FC-21: no warning", () => {
	it.each<[string, (sub: Sub, send: Send) => void]>([
		[
			"a matcher refuses the message",
			(sub, send) => {
				for (const id of [1, 2, 3]) send("orders", { id });
				sub.waitMessage("orders", { matcher: ({ payload }) => Object(payload).id === 1 });
			},
		],
		[
			"a hook handles both",
			(sub, send) => {
				sub.onMessage("orders");
				send();
				sub.waitMessage("orders");
				send();
			},
		],
		[
			"a second wait takes it",
			(sub, send) => {
				send();
				send();
				sub.waitMessage("orders");
				sub.waitMessage("orders");
			},
		],
		[
			"the matcher throws when it is asked again",
			(sub, send) => {
				let calls = 0;
				send();
				send();
				sub.waitMessage("orders", {
					matcher: () => {
						if (++calls > 1) throw new Error("asked again");
						return true;
					},
				});
			},
		],
	])("%s", async (_, build) => {
		const result = await runWith(build);
		expect(result.passed, result.error).toBe(true);
		expect(result.warnings).toEqual([]);
	});

	it("a wait that got no message tells its own error", async () => {
		const result = await runWith((sub, send) => {
			send("bills");
			sub.waitMessage("orders").timeout(30);
		});
		expect(result.failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(result.warnings).toEqual([]);
	});

	it("nothing of the test case before", async () => {
		const adapter = new PatternQueue("topic");
		const subscriber = new Subscriber("sub", { adapter });
		const take = (test: TestCaseBuilder) => {
			act(test, () => adapter.send("orders", ORDER));
			test.use(subscriber).waitMessage("orders");
		};
		const first = await runCase([subscriber], take);
		const second = await runCase([subscriber], take);
		expect([first, second].map(({ passed, warnings }) => [passed, warnings])).toEqual([
			[true, []],
			[true, []],
		]);
	});
});

describe("T-FC-22: patterns and several topics", () => {
	it("a pattern", async () => {
		const result = await runWith((sub, send) => {
			send("orders.created");
			send("orders.shipped");
			sub.waitMessage("orders.*");
		});
		expect(textsOf(result)).toEqual(doubled('waitMessage("orders.*")', "orders.shipped"));
	});

	it("waitMessageFrom()", async () => {
		const result = await runWith((sub, send) => {
			send("orders");
			send("bills");
			sub.waitMessageFrom(["orders", "bills"]);
		});
		expect(textsOf(result)).toEqual(doubled('waitMessage("orders, bills")', "bills"));
	});

	it("test cases at the same time on one topic: each sees the message of the other one", async () => {
		const adapter = new PatternQueue("topic");
		const subscriber = new Subscriber("sub", { adapter });
		const both = Promise.withResolvers<void>();
		let ready = 0;
		const build = (id: number, own: boolean) => (test: TestCaseBuilder) => {
			act(test, () => (++ready % 2 === 0 ? both.resolve() : both.promise));
			act(test, () => adapter.send("orders", { id }));
			test
				.use(subscriber)
				.waitMessage("orders", own ? { matcher: ({ payload }) => Object(payload).id === id } : undefined);
			act(test, () => new Promise((resolve) => setTimeout(resolve, 50)));
		};
		const loose = await runCases([subscriber], { a: build(1, false), b: build(2, false) });
		expect(loose.testCases.map(({ warnings }) => warnings.length)).toEqual([1, 1]);
		const matched = await runCases([subscriber], { a: build(1, true), b: build(2, true) });
		expect(matched.testCases.map(({ warnings }) => warnings.length)).toEqual([0, 0]);
	});
});

const BROKERS = {
	Kafka: {
		isThere: isKafkaAvailable(),
		// The topic exists before the test case subscribes to it
		create: async (topic: string) => {
			await createTopics(getKafkaConfig().brokers, [topic]);
			return new KafkaAdapter({ brokers: getKafkaConfig().brokers, testMode: true });
		},
	},
	RabbitMQ: {
		isThere: isRabbitMQAvailable(),
		create: async (topic: string) => new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl, exchange: topic }),
	},
	Redis: {
		isThere: isRedisAvailable(),
		create: async () => {
			const { host, port } = getRedisConfig();
			return new RedisPubSubAdapter({ host, port });
		},
	},
};

describe.each(["Kafka", "RabbitMQ", "Redis"] as const)("T-FC-24: with %s", (name) => {
	const { isThere, create } = BROKERS[name];

	/** Sends the orders 1, 1 and 2 and waits for 1 and for 2 */
	async function run(topic: string, hasHook: boolean): Promise<TestCaseResult> {
		const adapter = await create(topic);
		const [subscriber, publisher] = [new Subscriber("sub", { adapter }), new Publisher("pub", { adapter })];
		return runCase([subscriber, publisher], (test) => {
			if (hasHook) test.use(subscriber).onMessage(topic);
			for (const id of [1, 1, 2]) test.use(publisher).publish(topic, { id });
			for (const id of [1, 2]) {
				const matcher = ({ payload }: { payload: unknown }) => Object(payload).id === id;
				test.use(subscriber).waitMessage(topic, { matcher }).timeout(15_000);
			}
		});
	}

	it.skipIf(!isThere)("a doubled message gets the warning", async () => {
		const topic = uniq("doubles");
		const result = await run(topic, false);
		expect(result.passed, result.error).toBe(true);
		expect(textsOf(result)).toEqual(doubled(`waitMessage("${topic}")`, topic));
	});

	it.skipIf(!isThere)("a hook beside the wait handles it", async () => {
		const topic = uniq("handled");
		const result = await run(topic, true);
		expect(result.passed, result.error).toBe(true);
		expect(result.warnings).toEqual([]);
	});
});
