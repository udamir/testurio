/** The other adapters keep their types, and the wrong entry is an adapter that nobody knows */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { Publisher, Subscriber, type TestCaseBuilder } from "testurio";
import { LooseType } from "./loose-type.js";

interface Topics {
	a: { id: string };
	b: { n: number };
}
const payload = { id: "1" };
const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
const rabbit = new RabbitMQAdapter({ url: "amqp://localhost", exchange: "events" });

export function declareSteps(test: TestCaseBuilder): void {
	const toKafka = test.use(new Publisher<Topics>("pub", { adapter: kafka }));
	const fromKafka = test.use(new Subscriber<Topics>("sub", { adapter: kafka }));
	const fromRabbit = test.use(new Subscriber<Topics>("sub", { adapter: rabbit }));
	const loose = test.use(new Publisher<Topics>("pub", { adapter: new LooseType() }));
	toKafka.publish("a", payload, { partition: 1 });
	fromKafka.onMessage("a").assert((message) => message.metadata.partition === 1);
	fromRabbit.onMessage("*").assert((message) => message.metadata.redelivered);
	loose.publish("a", payload);

	// @ts-expect-error the options are not known
	loose.publish("a", payload, { key: "1" });
	// @ts-expect-error an option of RabbitMQ
	toKafka.publish("a", payload, { routingKey: "" });
	// @ts-expect-error a pattern on Kafka
	fromKafka.onMessage("*");
}
