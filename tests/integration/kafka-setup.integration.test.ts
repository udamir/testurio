/**
 * Topics that exist before the test, as on a broker that does not create them on its own.
 */

import { expect, it } from "vitest";
import { createTopics, getKafkaConfig, groupsOfTopic, isKafkaAvailable, withKafkaAdmin } from "../containers";
import { runScript } from "../helpers/run-script";

it.skipIf(!isKafkaAvailable())(
	"T-MQ-19: works with topics created before, without warnings about the setup",
	async () => {
		const { brokers } = getKafkaConfig();
		const topic = `setup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		await createTopics(brokers, [topic], 3);

		const { stdout, stderr } = await runScript("kafka-exit", [brokers[0], topic, "setup"]);

		expect(JSON.parse(stdout).results).toEqual([{ passed: true }, { passed: true }]);
		expect(stderr).not.toMatch(/partitioner/i);
		const [{ partitions }] = await withKafkaAdmin(brokers, async (admin) => {
			const { topics } = await admin.fetchTopicMetadata({ topics: [topic] });
			return topics;
		});
		expect(partitions).toHaveLength(3);
		expect(await groupsOfTopic(brokers, topic)).toEqual([]);
	}
);
