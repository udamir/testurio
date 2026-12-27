# Test a System in a Container

The system under test runs in a container, the mocks and the test run on your machine. Two addresses are needed: the container has to reach the mocks, and the test has to reach the container.

| Address | Value |
|---|---|
| `listenAddress` of a mock | `{ host: '0.0.0.0', port: 0 }`. With `localhost` the container is refused |
| The mock, seen from the container | `host.docker.internal` and the port of `mock.address` |
| The container, seen from the test | `localhost` and the published port |

`0.0.0.0` also opens the mock to other machines in your network while the test runs.

## Example

This test uses [Testcontainers](https://node.testcontainers.org). Port `0` takes a free port, so tests on one machine do not disturb each other:

```bash
npm install testcontainers --save-dev
```

```typescript
import { afterAll, describe } from 'vitest';
import { scenarioTest } from '@testurio/vitest';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { Client, HttpProtocol, Server } from 'testurio';

interface Payments {
  pay: {
    request: { method: 'POST'; path: '/payments'; body: { amount: number } };
    response: { code: 201; body: { paid: boolean } };
  };
}
interface Orders {
  order: {
    request: { method: 'POST'; path: '/orders'; body: { amount: number } };
    response: { code: 201; body: { status: string } };
  };
}

const payments = new Server('payments', {
  protocol: new HttpProtocol<Payments>(),
  listenAddress: { host: '0.0.0.0', port: 0 },
  lifetime: 'file',
});

let container: StartedTestContainer | undefined;

const orders = new Client('orders', {
  protocol: new HttpProtocol<Orders>(),
  lifetime: 'file',
  // Called when the mock is running, so its port is known
  targetAddress: async () => {
    container ??= await new GenericContainer('orders:latest')
      .withEnvironment({ PAYMENTS_URL: `http://host.docker.internal:${payments.address.port}` })
      .withExtraHosts([{ host: 'host.docker.internal', ipAddress: 'host-gateway' }])
      .withExposedPorts(8080)
      .withWaitStrategy(Wait.forHttp('/health', 8080))
      .start();
    return { host: container.getHost(), port: container.getMappedPort(8080) };
  },
});

afterAll(async () => {
  await container?.stop();
});

describe('Orders', () => {
  const test = scenarioTest({ name: 'Orders in a container', components: [payments, orders] });

  test('an order is paid', (t) => {
    t.use(orders).request('order', { method: 'POST', path: '/orders', body: { amount: 10 } });
    t.use(payments)
      .waitRequest('pay', { method: 'POST', path: '/payments' })
      .assert((req) => req.body.amount === 10)
      .mockResponse(() => ({ code: 201, body: { paid: true } }));
    t.use(orders).onResponse('order').assert((res) => res.body.status === 'paid');
  });
});
```

## Start Order

1. The mock starts and gets its port.
2. The client asks its `targetAddress`. The function starts the container with the address of the mock and waits until the system is ready.
3. The test runs.

`lifetime: 'file'` keeps the mock and its port for all scenarios of the file. Without it the mock gets a new port in the next scenario, but the container still has the old one.

With fixed ports, for example with Docker Compose, the container can start earlier. The system must then not need the mocks for its own start.

## Without Testcontainers

```bash
docker run --rm -p 8080:8080 \
  --add-host=host.docker.internal:host-gateway \
  -e PAYMENTS_URL=http://host.docker.internal:4000 \
  orders:latest
```

Docker Desktop on macOS and Windows knows `host.docker.internal`. Docker on Linux needs `--add-host`, in the example above `withExtraHosts()`, and a firewall has to let the container reach the port of the mock.

This page was tested with Docker Desktop on macOS, not on Linux or Windows.
