/**
 * Brokers and data stores that are not there, do not answer or refuse the login. Each case runs in a
 * process of its own, which has to end by itself.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRabbitMQConfig, getRedisConfig, isRabbitMQAvailable, isRedisAvailable } from "../containers";
import type { QueueRunInput } from "../fixtures/scripts/queue-run";
import { startBrokerProxy } from "../helpers/broker-proxy";
import { getFreePort } from "../helpers/free-port";
import { buildQueueScript, type QueueScript } from "../helpers/queue-script";

type Kind = QueueRunInput["type"];

const COMPONENT = {
	rabbitmq: 'Publisher "pub"',
	"redis-pubsub": 'Publisher "pub"',
	"redis-data": 'DataSource "cache"',
};
const CASES: Array<[string, Kind]> = [
	["T-MQ-27: RabbitMQ", "rabbitmq"],
	["T-MQ-27: Redis Pub/Sub", "redis-pubsub"],
	["T-DS-05: Redis data source", "redis-data"],
];

function inputOf(type: Kind, host: string, port: number): QueueRunInput {
	if (type === "rabbitmq") return { type, config: { url: `amqp://user:s3cret-broker@${host}:${port}/vhost` } };
	return { type, config: { host, port, password: "s3cret-broker" } };
}

let script: QueueScript;
beforeAll(async () => {
	script = await buildQueueScript();
});
afterAll(() => script.remove());

async function expectStartError(input: QueueRunInput, parts: string[]) {
	const output = await script.run(input);
	expect(output.code, output.error).toBe("ERR_COMPONENT_START");
	for (const part of [COMPONENT[input.type], ...parts]) expect(output.error).toContain(part);
	expect(output.error).not.toContain("Connection is closed.");
	expect(output.inspected).not.toContain("s3cret");
	expect(output.stderr).toBe("");
	expect(output.lag).toBeLessThan(500);
	return output;
}

describe("A server that cannot be used", () => {
	it.each(CASES)("%s on a closed port", async (_, type) => {
		const port = await getFreePort();
		const { elapsed } = await expectStartError(inputOf(type, "127.0.0.1", port), [`127.0.0.1:${port}`, "ECONNREFUSED"]);
		expect(elapsed).toBeLessThan(2000);
	});

	it.each(CASES)("%s on a name with more than one address", async (_, type) => {
		const port = await getFreePort();
		await expectStartError(inputOf(type, "localhost", port), [`localhost:${port}`, "ECONNREFUSED"]);
	});

	it.each(CASES)("%s on an unknown host", async (_, type) => {
		await expectStartError(inputOf(type, "unknown.invalid", 1234), ["unknown.invalid:1234", "ENOTFOUND"]);
	});

	it.each(CASES)("%s that accepts the connection and says nothing", async (_, type) => {
		const proxy = await startBrokerProxy(undefined);
		const input = inputOf(type, "127.0.0.1", proxy.port);
		const { elapsed } = await expectStartError(input, [`127.0.0.1:${proxy.port}`]);
		const { attempts } = proxy;
		await proxy.close();
		expect(elapsed).toBeLessThan(6500);
		expect(attempts).toBe(1);
	});
});

describe("A server that refuses the login", () => {
	it.skipIf(!isRabbitMQAvailable())("T-MQ-27: RabbitMQ with a wrong password", async () => {
		const { host, port } = getRabbitMQConfig();
		const url = `amqp://guest:s3cret%2Fwrong@${host}:${port}`;
		await expectStartError({ type: "rabbitmq", config: { url } }, [`${host}:${port}`, "ACCESS_REFUSED"]);
	});

	it.skipIf(!isRabbitMQAvailable())("T-MQ-27: RabbitMQ with a wrong virtual host", async () => {
		const { host, port, amqpUrl } = getRabbitMQConfig();
		const config = { url: `${amqpUrl}/nowhere` };
		await expectStartError({ type: "rabbitmq", config }, [`${host}:${port}`, "nowhere"]);
	});

	it.skipIf(!isRedisAvailable()).each(["redis-pubsub", "redis-data"] as const)(
		"T-DS-05: %s with a wrong password",
		async (type) => {
			const { host, port } = getRedisConfig();
			const config = { host, port, password: "s3cret-redis" };
			const options = { username: "nobody" };
			const input: QueueRunInput =
				type === "redis-data"
					? { type, config: { ...config, options } }
					: { type, config: { ...config, redisOptions: options } };
			await expectStartError(input, [`${host}:${port}`, "WRONGPASS"]);
		}
	);
});
