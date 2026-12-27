/**
 * The examples and recipes of docs-site/examples/message-queues.md, as they are printed, against real brokers. The
 * system under test is written here with kafkajs, amqplib and ioredis. Each recipe passes without a warning when the
 * system is right, and fails with the text of its check when it is wrong.
 */

import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { json } from "node:stream/consumers";
import { SchemaRegistry, SchemaType } from "@kafkajs/confluent-schema-registry";
import { Redis } from "ioredis";
import { Kafka, type KafkaMessage, logLevel, type Producer } from "kafkajs";
import { TestCase, TestScenario } from "testurio";
import { afterEach, describe, expect, it } from "vitest";
import {
	createTopics,
	getKafkaConfig,
	getRabbitMQConfig,
	getRedisConfig,
	isKafkaAvailable,
	isRabbitMQAvailable,
	isRedisAvailable,
	withKafkaAdmin,
} from "../containers";
import { modulesOf, ROOT_DIR } from "../docs/snippets";
import { errorOf } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { RabbitClient, uniq } from "../helpers/rabbit-client";

const PAGE = "docs-site/examples/message-queues.md";
/** Topics, queues, exchanges, streams and groups of the page */
const NAMES =
	/'(order-created|order-shipped|orders|orders\.dead|price\.requests|price\.answers|users|payments|receipts|orders-stream|shop)'/g;

const TOPICS = ["order-created", "order-shipped", "users", "payments", "receipts"];

interface Order {
	customerId: string;
	total: number;
}

interface Answer {
	code: number;
	body?: unknown;
}

/** The parts of the system that every recipe can use. Each test has its own, with its own topics. */
class Shop {
	readonly ends: (() => Promise<unknown>)[] = [];
	readonly run = uniq("run");
	private readonly client = new Kafka({ brokers: getKafkaConfig().brokers, logLevel: logLevel.NOTHING });
	private readonly producer: Producer = this.client.producer();
	private orders = 0;
	/** What POST /orders does */
	place: (order: Order, orderId: string) => Promise<Answer | undefined> = async () => undefined;
	readonly users = new Map<string, string>();

	/** The name of the page, for this test only */
	name(name: string): string {
		return `${name}-${this.run}`;
	}

	/** Returns the port of the API. The broker of the tests takes about 250 topics, so these do not stay. */
	async start(topics: string[]): Promise<number> {
		const { brokers } = getKafkaConfig();
		const names = topics.map((topic) => this.name(topic));
		if (names.length > 0) await createTopics(brokers, names);
		this.ends.push(() => withKafkaAdmin(brokers, (admin) => admin.deleteTopics({ topics: names })));
		await this.producer.connect();
		this.ends.push(() => this.producer.disconnect());

		const server = createServer(async (request, response) => {
			const { code, body } =
				request.method === "POST" ? await this.placeOrder((await json(request)) as Order) : this.findUser(request.url);
			response.writeHead(code, { "content-type": "application/json" }).end(body && JSON.stringify(body));
		});
		const port = await getFreePort();
		await once(server.listen(port, "127.0.0.1"), "listening");
		this.ends.push(async () => server.close());
		return port;
	}

	private async placeOrder(order: Order): Promise<Answer> {
		const orderId = `ORD-${100 + this.orders++}`;
		return (await this.place(order, orderId)) ?? { code: 201, body: { orderId } };
	}

	private findUser(url = ""): Answer {
		const name = this.users.get(url.replace("/users/", ""));
		return name === undefined ? { code: 404 } : { code: 200, body: { name } };
	}

	async send(topic: string, key: string, value: unknown): Promise<void> {
		const text = value instanceof Buffer ? value : JSON.stringify(value);
		await this.producer.send({ topic: this.name(topic), messages: [{ key, value: text }] });
	}

	announce({ customerId, total }: Order, orderId: string): Promise<void> {
		return this.send("order-created", customerId, { orderId, customerId, total });
	}

	async consume(topic: string, handle: (message: KafkaMessage) => Promise<unknown>, autoCommit = true): Promise<void> {
		const consumer = this.client.consumer({
			groupId: this.name("shop"),
			maxWaitTimeInMs: 100,
			retry: { retries: 0, restartOnFailure: async () => false },
		});
		this.ends.push(() => consumer.disconnect());
		await consumer.connect();
		await consumer.subscribe({ topic: this.name(topic), fromBeginning: true });
		await consumer.run({
			autoCommit,
			autoCommitThreshold: 1,
			eachMessage: async ({ message }) => {
				await handle(message);
			},
		});
	}

	async rabbit(): Promise<RabbitClient["channel"]> {
		const client = await RabbitClient.connect();
		this.ends.push(() => client.close());
		return client.channel;
	}

	redis(): Redis {
		const redis = new Redis(getRedisConfig().url);
		this.ends.push(() => redis.quit());
		return redis;
	}

	async close(): Promise<void> {
		for (const end of this.ends.splice(0).reverse()) await end();
	}
}

interface Recipe {
	/** Text of the wrong system */
	fails: string;
	system: (shop: Shop, isRight: boolean) => Promise<void>;
}

const REFUSED: Answer = { code: 400, body: { error: "total" } };

const recipes: Record<string, Recipe> = {
	placeOrder: {
		fails: "has the id of the response",
		system: async (shop, isRight) => {
			shop.place = async (order, orderId) => {
				await shop.announce(order, isRight ? orderId : "ORD-1");
			};
		},
	},
	refused: {
		fails: "only the accepted order is announced",
		system: async (shop, isRight) => {
			shop.place = async (order, orderId) => {
				if (order.total > 0 || !isRight) await shop.announce(order, orderId);
				return order.total > 0 ? undefined : REFUSED;
			};
		},
	},
	once: {
		fails: "then the second",
		system: async (shop, isRight) => {
			shop.place = async (order, orderId) => {
				await shop.announce(order, orderId);
				if (!isRight) await shop.announce(order, orderId);
			};
		},
	},
	deadLetter: {
		fails: "was refused once",
		system: async (shop, isRight) => {
			const channel = await shop.rabbit();
			const [exchange, dead] = [shop.name("orders"), shop.name("orders.dead")];
			const queue = shop.name("shop-orders");
			await channel.assertExchange(exchange, "topic", { durable: true });
			await channel.assertQueue(dead);
			// The wrong system does not read its queue, and the message expires
			const messageTtl = isRight ? undefined : 50;
			await channel.assertQueue(queue, { deadLetterExchange: "", deadLetterRoutingKey: dead, messageTtl });
			await channel.bindQueue(queue, exchange, "#");
			if (isRight) await channel.consume(queue, (message) => message && channel.nack(message, false, false));
			shop.ends.push(async () => {
				await channel.deleteQueue(queue);
				await channel.deleteQueue(dead);
				await channel.deleteExchange(exchange);
			});
		},
	},
	asksForPrice: {
		fails: "has a price",
		system: async (shop, isRight) => {
			const channel = await shop.rabbit();
			const queue = shop.name("price.requests");
			await channel.assertQueue(queue, { autoDelete: true });
			await channel.consume(
				queue,
				(message) => {
					const { replyTo, correlationId } = message?.properties ?? {};
					channel.sendToQueue(replyTo, Buffer.from(JSON.stringify({ price: isRight ? 10 : 0 })), { correlationId });
				},
				{ noAck: true }
			);
		},
	},
	answersPrice: {
		fails: "is accepted",
		system: async (shop, isRight) => {
			const channel = await shop.rabbit();
			const { queue: replyTo } = await channel.assertQueue("", { exclusive: true });
			shop.place = async (_, orderId) => {
				const answer = new Promise<number>((resolve, reject) => {
					void channel.consume(
						replyTo,
						(message) => {
							if (message?.properties.correlationId !== orderId) reject(new Error("answer to another request"));
							else resolve(JSON.parse(message.content.toString()).price);
						},
						{ noAck: true }
					);
				});
				const request = Buffer.from(JSON.stringify({ orderId }));
				channel.sendToQueue(shop.name("price.requests"), request, { replyTo, correlationId: orderId });
				return (await answer) === 10 && isRight ? undefined : REFUSED;
			};
		},
	},
	deletedUser: {
		fails: "Retry",
		system: (shop, isRight) =>
			shop.consume("users", async ({ key, value }) => {
				if (value) shop.users.set(String(key), JSON.parse(value.toString()).name);
				else if (isRight) shop.users.delete(String(key));
			}),
	},
	brokenMessage: {
		fails: 'waited for message "order-shipped',
		system: (shop, isRight) =>
			shop.consume("order-created", async ({ value }) => {
				let order: { orderId: string };
				try {
					order = JSON.parse(String(value));
				} catch (error) {
					if (isRight) return;
					throw error;
				}
				await shop.send("order-shipped", order.orderId, { orderId: order.orderId, trackingNumber: "T-10" });
			}),
	},
	readAll: {
		fails: "Retry",
		system: (shop, isRight) => shop.consume("order-created", async () => {}, isRight),
	},
	payment: {
		fails: "with the same amount",
		system: async (shop, isRight) => {
			const { schemaRegistryUrl = "" } = getKafkaConfig();
			const registry = new SchemaRegistry({ host: schemaRegistryUrl });
			const fields = [
				{ name: "orderId", type: "string" },
				{ name: "amount", type: "int" },
			];
			const schema = JSON.stringify({ type: "record", name: "Payment", namespace: "shop", fields });
			for (const topic of ["payments", "receipts"]) {
				await registry.register({ type: SchemaType.AVRO, schema }, { subject: `${shop.name(topic)}-value` });
			}
			await shop.consume("payments", async ({ value }) => {
				if (!value) return;
				const { orderId, amount } = await registry.decode(value);
				const id = await registry.getLatestSchemaId(`${shop.name("receipts")}-value`);
				await shop.send("receipts", orderId, await registry.encode(id, { orderId, amount: isRight ? amount : 3 }));
			});
		},
	},
	streamed: {
		fails: "there is one",
		system: async (shop, isRight) => {
			const redis = shop.redis();
			const stream = shop.name("orders-stream");
			shop.ends.push(() => redis.del(stream));
			shop.place = async ({ customerId }, orderId) => {
				for (let i = 0; i < (isRight ? 1 : 2); i++)
					await redis.xadd(stream, "*", "id", orderId, "customer", customerId);
			};
		},
	},
};

/** Examples in which the test is on both sides */
const EXAMPLES = ["created", "shipped", "highValue", "inSteps"];

const isReady = isKafkaAvailable() && isRabbitMQAvailable() && isRedisAvailable();

describe.skipIf(!isReady)("T-17: the examples of the page about message queues", () => {
	let shop: Shop | undefined;
	afterEach(async () => {
		await shop?.close();
		shop = undefined;
	});

	/** Runs a test case of the page with the brokers and the names of this test */
	async function run(example: string, start?: Recipe["system"], isRight = true) {
		const system = new Shop();
		shop = system;
		const modules = modulesOf(PAGE);
		const found = modules.find(({ code }) => code.includes(`const ${example} = testCase(`));
		const port = await system.start(TOPICS.filter((topic) => found?.code.includes(`'${topic}'`)));
		await start?.(system, isRight);

		const { host, port: redisPort } = getRedisConfig();
		const { brokers, schemaRegistryUrl = "" } = getKafkaConfig();
		const adapt = (source: string) =>
			source
				.replaceAll(NAMES, (_, name) => `'${system.name(name)}'`)
				.replaceAll("localhost:9092", brokers[0])
				.replaceAll("amqp://localhost:5672", getRabbitMQConfig().amqpUrl)
				.replaceAll("host: 'localhost', port: 6379", `host: '${host}', port: ${redisPort}`)
				.replaceAll("http://localhost:8081", schemaRegistryUrl)
				.replaceAll("port: 3000", `port: ${port}`);

		await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
		const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-recipes-"));
		system.ends.push(() => rm(directory, { recursive: true, force: true }));
		for (const { name, source } of modules) await writeFile(path.join(directory, `${name}.ts`), adapt(source));

		const { [example]: testCase } = await import(path.join(directory, `${found?.name}.ts`));
		if (!(testCase instanceof TestCase)) throw new Error(`the page has no test case "${example}"`);
		return new TestScenario({ name: example, components: [], failOnWarnings: true }).run(testCase);
	}

	it("runs every test case of the page", () => {
		const names = modulesOf(PAGE).flatMap(({ code }) => [...code.matchAll(/^const (\w+) = testCase\(/gm)]);
		expect(names.map(([, name]) => name).sort()).toEqual([...EXAMPLES, ...Object.keys(recipes)].sort());
	});

	it.each(EXAMPLES)("%s passes", async (example) => {
		const result = await run(example);
		expect(result.passed, errorOf(result)).toBe(true);
	});

	it.each(Object.entries(recipes))("%s passes with the right system", async (example, { system }) => {
		const result = await run(example, system);
		expect(result.passed, errorOf(result)).toBe(true);
	});

	it.each(Object.entries(recipes))("%s fails with a wrong system", async (example, { system, fails }) => {
		const result = await run(example, system, false);
		expect(result.passed).toBe(false);
		expect(errorOf(result)).toContain(fails);
	});
});
