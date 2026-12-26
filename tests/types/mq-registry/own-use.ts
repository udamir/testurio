/** Each adapter has its own options and messages, whatever the order in `MQAdapters` is */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { Publisher, Subscriber, type TestCaseBuilder } from "testurio";
import { Archived, Audit, Memory, Sharded } from "./own.js";

interface Topics {
	a: { id: string };
	b: { n: number };
}
const payload = { id: "1" };

export function declareSteps(test: TestCaseBuilder): void {
	const memory = test.use(new Publisher<Topics>("pub", { adapter: new Memory() }));
	const sharded = test.use(new Publisher<Topics>("pub", { adapter: new Sharded() }));
	const archived = test.use(new Publisher<Topics>("pub", { adapter: new Archived() }));
	const audit = test.use(new Publisher<Topics>("pub", { adapter: new Audit({ brokers: [] }) }));
	const kafka = test.use(new Publisher<Topics>("pub", { adapter: new KafkaAdapter({ brokers: [] }) }));
	memory.publish("a", payload, { delay: 1 });
	sharded.publish("a", payload, { delay: 1, shard: 1 });
	sharded.publishBatch("a", [{ payload, shard: 1 }]);
	archived.publish("a", payload, { delay: 1, shard: 1, days: 1 });
	audit.publish("a", payload, { user: "u" });
	kafka.publish("a", payload, { partition: 1 });

	const fromMemory = test.use(new Subscriber<Topics>("sub", { adapter: new Memory() }));
	const fromSharded = test.use(new Subscriber<Topics>("sub", { adapter: new Sharded() }));
	const fromAudit = test.use(new Subscriber<Topics>("sub", { adapter: new Audit({ brokers: [] }) }));
	fromSharded.onMessage("a").assert((message) => message.shard === message.attempt && message.payload.id === "1");
	fromAudit.onMessage("a").assert((message) => message.metadata.partition === 1);

	// @ts-expect-error an option of Sharded
	memory.publish("a", payload, { shard: 1 });
	// @ts-expect-error an option of Sharded in a batch
	memory.publishBatch("a", [{ payload, shard: 1 }]);
	// @ts-expect-error an option of Archived
	sharded.publish("a", payload, { days: 1 });
	// @ts-expect-error an option of Kafka
	audit.publish("a", payload, { user: "u", partition: 1 });
	// @ts-expect-error the user is missing
	audit.publish("a", payload, { key: "k" });
	// @ts-expect-error an option of Audit
	kafka.publish("a", payload, { user: "u" });
	// @ts-expect-error a field of Sharded
	fromMemory.onMessage("a").assert((message) => message.shard);
	// @ts-expect-error a wrong payload
	archived.publish("a", { id: 1 });
}
