/**
 * Publishing to a broker that does not answer any more.
 */

import { once } from "node:events";
import { connect } from "node:net";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import { type IMQAdapter, Publisher } from "testurio";
import { describe, expect, it } from "vitest";
import { getRabbitMQConfig, getRedisConfig, isRabbitMQAvailable, isRedisAvailable } from "../containers";
import { startBrokerProxy } from "../helpers/broker-proxy";
import { act, runCase } from "../helpers/run-case";

type Publish = "publish" | "publishBatch";

async function publishToFrozen(
	broker: { host: string; port: number },
	createAdapter: (port: number) => IMQAdapter,
	method: Publish
) {
	const proxy = await startBrokerProxy(broker, "freeze");
	const publisher = new Publisher("pub", { adapter: createAdapter(proxy.port) });
	let startedAt = 0;
	try {
		const result = await runCase([publisher], (test) => {
			act(test, async () => {
				await once(connect(proxy.troublePort, "127.0.0.1"), "close");
				startedAt = performance.now();
			});
			if (method === "publish") test.use(publisher).publish("orders", { id: 1 });
			else test.use(publisher).publishBatch("orders", [{ payload: { id: 1 } }, { payload: { id: 2 } }]);
		});
		return { code: result.failure?.code, error: result.error, elapsed: performance.now() - startedAt };
	} finally {
		await proxy.close();
	}
}

const expectLimit = ({ code, error, elapsed }: Awaited<ReturnType<typeof publishToFrozen>>) => {
	expect(code, error).toBe("ERR_PUBLISH");
	expect(error).toContain("did not answer within 10000 ms");
	expect(elapsed).toBeGreaterThan(9_900);
	expect(elapsed).toBeLessThan(13_000);
};

describe.concurrent("a frozen broker", () => {
	it.skipIf(!isRabbitMQAvailable()).each<Publish>(["publish", "publishBatch"])("RabbitMQ: %s", async (method) => {
		const { host, port, username, password } = getRabbitMQConfig();
		const createAdapter = (at: number) =>
			new RabbitMQAdapter({ url: `amqp://${username}:${password}@127.0.0.1:${at}` });
		expectLimit(await publishToFrozen({ host, port }, createAdapter, method));
	});

	it.skipIf(!isRedisAvailable()).each<Publish>(["publish", "publishBatch"])("Redis: %s", async (method) => {
		const { host, port } = getRedisConfig();
		const createAdapter = (at: number) => new RedisPubSubAdapter({ host: "127.0.0.1", port: at });
		expectLimit(await publishToFrozen({ host, port }, createAdapter, method));
	});
});
