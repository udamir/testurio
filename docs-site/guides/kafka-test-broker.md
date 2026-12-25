# Kafka Broker for Tests

Every test case with a `Subscriber` joins a consumer group of its own. With its default settings a broker waits 3 s before a new group may start, so each of these test cases takes 3 s longer. Two settings of the broker make the difference:

| Setting | Default | For tests | Why |
|---|---|---|---|
| `group.initial.rebalance.delay.ms` | `3000` | `0` | No pause for a new group |
| `offsets.topic.replication.factor` | `3` | `1` | Needed for a single broker |

They cannot be set by a client.

## Docker Compose

```yaml
# docker-compose.kafka-tests.yml
services:
  kafka:
    image: confluentinc/cp-kafka:7.5.0
    ports:
      - "9092:9092"
    environment:
      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: "broker,controller"
      KAFKA_CONTROLLER_QUORUM_VOTERS: "1@kafka:9093"
      KAFKA_LISTENERS: "PLAINTEXT://0.0.0.0:9092,CONTROLLER://0.0.0.0:9093"
      KAFKA_ADVERTISED_LISTENERS: "PLAINTEXT://localhost:9092"
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: "PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT"
      KAFKA_CONTROLLER_LISTENER_NAMES: "CONTROLLER"
      KAFKA_INTER_BROKER_LISTENER_NAME: "PLAINTEXT"
      CLUSTER_ID: "MkU3OEVBNTcwNTJENDM2Qk"
```

### Redpanda

```yaml
services:
  redpanda:
    image: redpandadata/redpanda:v23.3.0
    command:
      - redpanda
      - start
      - --kafka-addr=PLAINTEXT://0.0.0.0:9092
      - --advertise-kafka-addr=PLAINTEXT://localhost:9092
      - --set redpanda.group_initial_rebalance_delay=0ms
    ports:
      - "9092:9092"
```

Topics need no preparation: the adapter creates them.

## Testurio

Use `testMode` for a local broker, so that a wrong address or a broker that hangs is reported sooner:

```typescript
import { KafkaAdapter } from '@testurio/adapter-kafka';

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'], testMode: true });
```

If joining still takes too long for many parallel test cases, run fewer at the same time or raise `groupJoinTimeoutMs`. See [@testurio/adapter-kafka](/api/adapter-kafka) for all options.
