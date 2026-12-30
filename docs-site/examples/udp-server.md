# UDP Server

testurio has no UDP component. This example builds one with [`testurio/extend`](/advanced/extend): a server that receives metrics such as `orders:5`. Metric names and values are typed, and the test waits for a metric as it waits for any other message.

## The Server

```typescript
// metrics-server.ts
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { defineComponent, event } from 'testurio/extend';

type Kind = 'number' | 'text';
type ValueOf<K extends Kind> = K extends 'number' ? number : string;
interface Sender {
  address: string;
  port: number;
}
// What a test sees, what a hook may answer, and who sent it
const metric = event<string | number, string, Sender>('metric');

export function metricsServer<M extends Record<string, Kind>>(name: string, metrics: M) {
  type Name = keyof M & string;

  return defineComponent({
    kind: 'MetricsServer',
    name,
    role: 'server',

    start: async ({ emit, fail }) => {
      const socket = createSocket('udp4');
      socket.on('message', (bytes, sender) => {
        const [key = '', text = ''] = bytes.toString().split(':');
        const value = metrics[key] === 'number' ? Number(text) : text;
        emit(metric.of(key), value, sender)
          .then((result) => {
            if (result.kind === 'answer') socket.send(result.answer, sender.port, sender.address);
          })
          .catch(fail);
      });
      socket.bind(0, '127.0.0.1');
      await once(socket, 'listening');
      return socket;
    },
    stop: (socket) => {
      socket.close();
    },
    expose: (socket) => ({
      get port(): number {
        return socket().address().port;
      },
    }),

    steps: (make) => ({
      onMetric: <K extends Name>(key: K) =>
        make.on(metric.of<ValueOf<M[K]>>(key), { methods: ({ answer }) => ({ reply: answer }) }),
      waitMetric: <K extends Name>(key: K) =>
        make.wait(metric.of<ValueOf<M[K]>>(key), { methods: ({ answer }) => ({ reply: answer }) }),
    }),
  });
}
```

- With `role: 'server'` it starts before the clients, a metric belongs to the one test case that takes it, and one that nobody takes is a warning. See [Role](/advanced/extend-reference#role).
- `start` opens the socket, `stop` closes it. The scenario calls both.
- `metric.of(key)` is the event under one name, with the type of its value. `emit` gives each metric to the hooks and waits of the test. When a hook answers, the server sends the answer back.
- `expose` adds the `port` to the component. It is free to use after the start.
- `steps` are the methods of the test. `assert()`, `timeout()` and the other methods of a chain come from testurio.

## A Client for the Test

In a real test your service sends the metrics. Here a small client does it. `testCase` opens a socket of its own for each test case, at its first step:

```typescript
// udp-client.ts
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { defineComponent, event } from 'testurio/extend';

const reply = event<string>('reply');

export const udpClient = (name: string, port: () => number) =>
  defineComponent({
    kind: 'UdpClient',
    name,
    testCase: {
      open: async ({ emit, fail }) => {
        const socket = createSocket('udp4');
        socket.on('message', (bytes) => {
          emit(reply, bytes.toString()).catch(fail);
        });
        socket.bind(0, '127.0.0.1');
        await once(socket, 'listening');
        return socket;
      },
      close: (socket) => {
        socket.close();
      },
    },
    steps: (make) => ({
      send: (text: string) =>
        make.action(text, async ({ own }) => {
          (await own()).send(text, port(), '127.0.0.1');
        }),
      waitReply: () => make.wait(reply),
    }),
  });
```

## The Test

This file imports the two others:

```typescript
// metrics.ts
import { TestScenario, testCase } from 'testurio';
import { metricsServer } from './metrics-server.ts';
import { udpClient } from './udp-client.ts';

const metrics = metricsServer('metrics', { orders: 'number', region: 'text' });
const udp = udpClient('udp', () => metrics.port);

const scenario = new TestScenario({
  name: 'Metrics over UDP',
  components: [metrics, udp],
});

const metricArrives = testCase('A metric arrives', (test) => {
  test.use(udp).send('orders:5');
  test.use(metrics).waitMetric('orders').assert('five orders', (count) => count === 5);
});

const serverReplies = testCase('The server replies', (test) => {
  test.use(metrics).onMetric('region').reply((region) => `got ${region}`);
  test.use(udp).send('region:eu');
  test.use(udp).waitReply().assert('confirmed', (text) => text === 'got eu');
});

const result = await scenario.run(metricArrives, serverReplies);
console.log(result.passed);
```

Node runs it as it is, with `"type": "module"` in `package.json`. It prints `true`:

```bash
node metrics.ts
```

Node needs the `.ts` in the imports. TypeScript allows it with this `tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "nodenext",
    "target": "es2023",
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true
  }
}
```

Mistakes are compile errors:

```ts fragment
test.use(metrics).waitMetric('order'); // no such metric
test.use(metrics).waitMetric('region').assert((region) => region.toFixed() === ''); // a text, not a number
test.use(metrics).onMetric('orders').reply(() => 5); // the answer is a string
```

When the check expects 6 orders, the message names the component, the step and the line of the test:

```text
Assertion failed: five orders
  The predicate returned false.
  Received: 5
  At: test case "A metric arrives", step 2/2 waitMetric("orders"), MetricsServer "metrics", metrics.ts:16:42
```
