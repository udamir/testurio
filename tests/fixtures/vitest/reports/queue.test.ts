/** Messages of RabbitMQ with everything that they can carry */

import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { scenarioTest } from "@testurio/vitest";
import { Publisher, Subscriber } from "testurio";
import { describe } from "vitest";

const { QUEUE = "", RABBIT_URL = "" } = process.env;
const secret = "s3cret-one";

describe.skipIf(!RABBIT_URL)("Orders", () => {
	const adapter = new RabbitMQAdapter({ url: RABBIT_URL });
	const [pub, sub] = [new Publisher("pub", { adapter }), new Subscriber("sub", { adapter })];
	const test = scenarioTest({ components: [pub, sub] });

	test("Everything", (t) => {
		// The other program has sent it before
		t.use(sub).waitMessage(`${QUEUE}-in`, { matcher: ({ payload }) => payload !== null });
		t.use(sub).waitMessage(`${QUEUE}-in`, { matcher: ({ payload }) => payload === null });
		const headers = { attempt: 2, "x-delay": 5000, authorization: secret };
		t.use(pub).publishBatch(`${QUEUE}-out`, [
			{ payload: { id: 1, password: secret }, key: "ORD-1", headers, expiration: 60_000 },
			{ payload: null, key: "ORD-2" },
		]);
		t.use(pub).publish(`${QUEUE}-out`, null);
	});

	test("Refused option", (t) => {
		t.use(pub).publish(`${QUEUE}-out`, 1, () => ({ headers: { authorization: { value: secret } } }) as never);
	});
});
