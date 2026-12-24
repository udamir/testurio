/**
 * Kafka Container Utility for Integration Tests
 *
 * Provides helper functions to start and stop Redpanda containers
 * (Kafka-compatible) using testcontainers for integration testing.
 */

import { RedpandaContainer, type StartedRedpandaContainer } from "@testcontainers/redpanda";
import { type Admin, Kafka, logLevel } from "kafkajs";

export interface KafkaTestContext {
	container: StartedRedpandaContainer;
	brokers: string[];
	host: string;
	port: number;
	schemaRegistryUrl?: string;
	restProxyUrl?: string;
}

export interface KafkaContainerOptions {
	/** Docker image to use (default: uses Redpanda v24.2.4) */
	image?: string;
	/** Enable Schema Registry (default: false) */
	enableSchemaRegistry?: boolean;
	/** Enable REST Proxy (default: false) */
	enableRestProxy?: boolean;
}

/** Default Redpanda image - v24.2.4 is stable and well-tested */
const DEFAULT_REDPANDA_IMAGE = "docker.redpanda.com/redpandadata/redpanda:v24.2.4";

/**
 * Start a Redpanda (Kafka-compatible) container for testing.
 *
 * Testcontainers automatically allocates available ports on the host,
 * eliminating port conflicts between parallel test files.
 *
 * Note: RedpandaContainer already exposes all required ports (9092, 8081, 8082, 9644)
 * internally. Do NOT call withExposedPorts() as it will overwrite the internal configuration.
 *
 * @param options - Optional configuration
 * @returns Kafka test context with connection details
 *
 * @example
 * ```typescript
 * const kafka = await startKafkaContainer();
 * // kafka.brokers = ["localhost:55123"]
 * // kafka.host = "localhost"
 * // kafka.port = 55123 (dynamically allocated)
 * ```
 */
export async function startKafkaContainer(options?: KafkaContainerOptions): Promise<KafkaTestContext> {
	// RedpandaContainer requires explicit image parameter in v11.x+
	// Do NOT call withExposedPorts() - RedpandaContainer already configures all ports internally
	const image = options?.image ?? DEFAULT_REDPANDA_IMAGE;
	const container = new RedpandaContainer(image)
		// Overlay /etc/redpanda/.bootstrap.yaml with group_initial_rebalance_delay=0
		// to eliminate the 3 s coordinator-rebalance penalty on first JoinGroup. The
		// wrapper's stock bootstrap.yaml (kafka_enable_authorization / auto_create_topics_enabled)
		// is preserved verbatim; we only append the rebalance setting. Last-write-wins for
		// duplicate copy targets, so this overrides the wrapper's constructor copy.
		// Redpanda cluster property is `group_initial_rebalance_delay` (no `_ms` suffix —
		// rpk's `--set redpanda.group_initial_rebalance_delay=0ms` documented in
		// docs-site/guides/kafka-test-broker.md:67). YAML integer = milliseconds.
		.withCopyContentToContainer([
			{
				content: [
					"kafka_enable_authorization: false",
					"auto_create_topics_enabled: true",
					"group_initial_rebalance_delay: 0",
					"",
				].join("\n"),
				target: "/etc/redpanda/.bootstrap.yaml",
			},
		]);

	const started = await container.start();

	// TESTCONTAINERS_HOST_OVERRIDE is set in global-setup.ts to force IPv4
	const host = started.getHost();
	const port = started.getMappedPort(9092);

	const context: KafkaTestContext = {
		container: started,
		brokers: [`${host}:${port}`],
		host,
		port,
	};

	// Schema Registry and REST Proxy are always available (exposed by default)
	if (options?.enableSchemaRegistry) {
		const schemaPort = started.getMappedPort(8081);
		context.schemaRegistryUrl = `http://${host}:${schemaPort}`;
	}

	if (options?.enableRestProxy) {
		const restPort = started.getMappedPort(8082);
		context.restProxyUrl = `http://${host}:${restPort}`;
	}

	return context;
}

/**
 * Stop a Kafka/Redpanda container.
 *
 * @param ctx - Kafka test context returned from startKafkaContainer
 */
export async function stopKafkaContainer(ctx: KafkaTestContext): Promise<void> {
	await ctx.container.stop();
}

/** Look at a broker, or prepare it, beside the adapter */
export async function withKafkaAdmin<T>(brokers: string[], work: (admin: Admin) => Promise<T>): Promise<T> {
	const admin = new Kafka({ brokers, logLevel: logLevel.NOTHING }).admin();
	await admin.connect();
	try {
		return await work(admin);
	} finally {
		await admin.disconnect();
	}
}

/** Create topics and wait until they can be used */
export async function createTopics(brokers: string[], topics: string[], numPartitions = 1): Promise<void> {
	await withKafkaAdmin(brokers, async (admin) => {
		await admin.createTopics({ topics: topics.map((topic) => ({ topic, numPartitions })), waitForLeaders: false });
		// Kafka knows a new topic some time after it has confirmed it
		const isReady = () => Promise.all(topics.map((topic) => admin.fetchTopicOffsets(topic)));
		for (let attempt = 0; attempt < 50; attempt++) {
			if (await isReady().catch(() => undefined)) return;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error(`Topics are not ready: ${topics.join(", ")}`);
	});
}

/** Consumer groups that have read the topic, or have a place in it */
export async function groupsOfTopic(brokers: string[], topic: string): Promise<string[]> {
	return withKafkaAdmin(brokers, async (admin) => {
		const { groups } = await admin.listGroups();
		const found = await Promise.all(
			groups.map(async ({ groupId }) => {
				const [{ partitions }] = await admin.fetchOffsets({ groupId, topics: [topic] });
				return partitions.some(({ offset }) => offset !== "-1") ? [groupId] : [];
			})
		);
		return found.flat();
	});
}
