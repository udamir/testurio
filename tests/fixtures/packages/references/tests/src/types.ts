import {
	createPublisher,
	fromRabbit,
	kafka,
	LateAdapter,
	memory,
	redis,
	type Topics,
	toKafka,
	waitForOrder,
} from "@shop/kit";
import { Publisher, Subscriber, type TestCaseBuilder } from "testurio";

export function declareSteps(test: TestCaseBuilder): void {
	test.use(toKafka).publish("users", null, { partition: 1 });
	test.use(new Publisher<Topics>("pub", { adapter: kafka })).publish("users", null, { partition: 1 });
	const orders = waitForOrder(test.use(fromRabbit));
	orders.assert((message) => message.payload.orderId === "1" && message.metadata.redelivered);
	const fromRedis = test.use(new Subscriber<Topics>("sub", { adapter: redis }));
	fromRedis.onMessage("orders.*").assert((message) => message.payload.orderId === "1");
	const toMemory = test.use(createPublisher("pub"));
	toMemory.publish("users", null, { delay: 1 });
	test.use(new Publisher<Topics>("pub", { adapter: memory })).publish("users", null, { delay: 1 });
	const late = test.use(new Publisher<Topics>("late", { adapter: new LateAdapter() }));
	late.publish("users", null);

	// @ts-expect-error an option of RabbitMQ
	test.use(toKafka).publish("users", null, { routingKey: "" });
	// @ts-expect-error a field that the payload does not have
	orders.assert((message) => message.payload.id);
	// @ts-expect-error a wrong option of an own adapter
	toMemory.publish("users", null, { key: "1" });
	// @ts-expect-error the registration is in a file that nobody imports
	late.publish("users", null, { delay: 1 });
}
