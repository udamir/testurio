/**
 * Messages of a queue in the reports of @testurio/vitest: they come from the process of the tests.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRabbitMQConfig, isRabbitMQAvailable } from "../containers";
import { RabbitClient, uniq } from "../helpers/rabbit-client";
import { type ReportedRun, runReported } from "../helpers/reported";

describe.skipIf(!isRabbitMQAvailable())("Messages of RabbitMQ in a report", { timeout: 60_000 }, () => {
	let system: RabbitClient;
	let run: ReportedRun;
	const QUEUE = uniq("report");
	const timestamp = 1_798_277_297;

	beforeAll(async () => {
		system = await RabbitClient.connect();
		for (const queue of [`${QUEUE}-in`, `${QUEUE}-out`]) await system.channel.assertQueue(queue, { durable: false });
		const headers = {
			attempt: 2,
			"x-testurio-key": "ORD-1",
			bytes: Buffer.from("raw"),
			table: { password: "s3cret-two", n: 1 },
			"api-key": Buffer.from("s3cret-three"),
		};
		const payload = Buffer.from('{"id":1,"token":"s3cret-four"}');
		system.channel.sendToQueue(`${QUEUE}-in`, payload, { headers, timestamp, correlationId: "c-1" });
		system.channel.sendToQueue(`${QUEUE}-in`, Buffer.from("null"), { headers: { "x-testurio-key": "ORD-2" } });
		const env = { QUEUE, RABBIT_URL: getRabbitMQConfig().amqpUrl, NEEDS_PAYLOADS: "1", VERBOSE: "1" };
		run = await runReported(["reports/queue.test.ts"], { env });
	}, 60_000);
	afterAll(async () => {
		for (const queue of [`${QUEUE}-in`, `${QUEUE}-out`]) await system.channel.deleteQueue(queue);
		await system.close();
	});

	/** What the reporter in the main process has got for each step of the first test */
	const messages = () => run.of("onStepComplete").map(({ metadata }) => metadata?.message);

	it("headers, key, bytes, time and an empty message of what arrived", () => {
		expect(run.tests.get("Orders > Everything"), run.output).toMatchObject({ status: "passed" });
		const [full, empty] = messages();
		expect(full).toMatchObject({
			topic: `${QUEUE}-in`,
			payload: { id: 1, token: "***" },
			key: "ORD-1",
			headers: { attempt: "2", bytes: "raw", "api-key": "***" },
			timestamp: timestamp * 1000,
			metadata: { properties: { correlationId: "c-1", timestamp, headers: { attempt: 2, "api-key": "***" } } },
		});
		expect(empty).toMatchObject({ payload: null, key: "ORD-2" });
		// Bytes stay bytes, and lists and tables keep their types
		const [step] = run.of("onStepComplete");
		expect(step.seen).toMatch(/bytes: (?:Buffer|Uint8Array)\(3\) \[|bytes: <Buffer 72 61 77>/);
		expect(step.seen).toContain("table: { password: '***', n: 1 }");
	});

	it("options of what was sent in a batch, and an empty message", () => {
		const [, , batch, single] = messages();
		expect(batch).toEqual([
			{
				payload: { id: 1, password: "***" },
				key: "ORD-1",
				headers: { attempt: 2, "x-delay": 5000, authorization: "***" },
				expiration: 60_000,
			},
			{ payload: null, key: "ORD-2" },
		]);
		expect(single).toBeNull();
		expect(run.output).toContain("message null");
	});

	it("no secret, neither in the payloads nor in an error or in the output", () => {
		expect(run.tests.get("Orders > Refused option")).toMatchObject({
			status: "failed",
			errors: [expect.stringContaining('Invalid option "headers.authorization"')],
		});
		for (const text of [run.output, run.events.join("\n")]) expect(text).not.toContain("s3cret");
	});
});
