/**
 * @testurio/adapter-kafka
 *
 * Kafka MQ adapter for testurio Publisher/Subscriber components.
 *
 * @example Every test case has a consumer group of its own (recommended)
 * ```typescript
 * import { Publisher, Subscriber, TestScenario, testCase } from "testurio";
 * import { KafkaAdapter } from "@testurio/adapter-kafka";
 *
 * const adapter = new KafkaAdapter({ brokers: ["localhost:9092"] });
 *
 * const publisher = new Publisher("pub", { adapter });
 * const subscriber = new Subscriber("sub", { adapter });
 *
 * const tc = testCase("publish + receive", (test) => {
 *   const pub = test.use(publisher);
 *   const sub = test.use(subscriber);
 *   pub.publish("events", { type: "user.created", userId: "123" });
 *   sub.waitMessage("events").assert((msg) => msg.topic === "events");
 * });
 *
 * const result = await new TestScenario({ name: "demo", components: [subscriber, publisher] }).run(tc);
 * if (!result.passed) process.exitCode = 1;
 * ```
 *
 * @example All test cases share one consumer group
 * ```typescript
 * import { KafkaAdapter } from "@testurio/adapter-kafka";
 *
 * const adapter = new KafkaAdapter({
 *   brokers: ["localhost:9092"],
 *   defaultSubscribeParams: { groupId: "shared-events", fromBeginning: true },
 * });
 * ```
 *
 * @packageDocumentation
 */

export { KafkaAdapter } from "./kafka.adapter";
export { type ConsumerJoinTimeoutDetails, ConsumerJoinTimeoutError } from "./kafka.errors";
export * from "./kafka.types";
