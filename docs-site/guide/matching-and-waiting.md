# Matching and Waiting

Which hook gets a message, who answers it, and how long a step waits.

## Which Hooks Get a Message

A hook matches when the type of the message (for HTTP the method and path) fits and its `matcher`, if there is one, accepts the message.

1. **Every matching `on...` hook gets the message**, not only the first one. Each of them starts from the original message, so a `transform()` of one hook is not seen by the others.
2. **One matching wait step gets it as well**: the first one that has not got a message yet. Two `waitMessage('ping')` steps take the first and the second `ping`.
3. **One hook decides** what becomes of the message: the first with an answer (`mockResponse()`, `mockEvent()`) or a `drop()`. In a proxy a `transform()` or `proxy()` decides as well.
4. **Hooks of the test case come before hooks of `init()`.** A test case can replace a common mock in this way.

<!-- snippet
import { AsyncClient, AsyncServer, Client, HttpProtocol, Server, TestScenario, testCase } from 'testurio';
import { WebSocketProtocol } from '@testurio/protocol-ws';

interface OrderFeed {
  clientMessages: { order: { price: number } };
  serverMessages: { confirmed: { price: number } };
}
-->

```typescript
interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200 | 404; body: { name: string } };
  };
}

const route = { method: 'GET', path: '/users/{id}' } as const;

const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const scenario = new TestScenario({ name: 'Users', components: [server, client] });

scenario.init((test) => {
  test.use(server).onRequest('getUser', route).mockResponse(() => ({ code: 200, body: { name: 'Alice' } }));
});

const unknownUser = testCase('unknown user', (test) => {
  const api = test.use(client);

  // Answers instead of the mock of init()
  test.use(server).onRequest('getUser', route).mockResponse(() => ({ code: 404, body: { name: '' } }));

  api.request('getUser', { method: 'GET', path: '/users/9' });
  api.onResponse('getUser').assert('not found', (res) => res.code === 404);
});
```

Two mocks for the same route in one test case do not share the work: the first answers every request. Use one mock that [counts its calls](/guide/hooks#answers-that-change), or give both a matcher.

## Matchers

A matcher is a synchronous function that gets the message and returns whether the hook wants it. An error inside a matcher counts as "no match" and fails the test case with `ERR_MATCHER_THREW`.

It is asked when the message arrives. That can be before the step begins, so compare with values that the test knows from the start. Compare with the answer of an earlier step in `.assert()` of a client or a `Subscriber`: these checks run with the step. A server checks [when the message arrives](#calls-in-any-order).

```typescript
const feed = new AsyncClient('feed', {
  protocol: new WebSocketProtocol<OrderFeed>(),
  targetAddress: { host: 'localhost', port: 8080 },
  autoConnect: true,
});

const orders = testCase('two orders', (test) => {
  const ws = test.use(feed);

  ws.sendMessage('order', { price: 1.9 });
  ws.sendMessage('order', { price: 0.5 });

  // Each step waits for its own message, in any order of arrival
  ws.waitEvent('confirmed', { matcher: (event) => event.price === 0.5 });
  ws.waitEvent('confirmed', { matcher: (event) => event.price === 1.9 });
});
```

## How Long a Step Waits

| Step | Waits for |
|---|---|
| `onResponse()`, `waitResponse()` | the response, 5 s |
| `waitRequest()`, `waitMessage()`, `waitMessageFrom()`, `waitEvent()` | a message, 5 s |
| `waitConnection()`, `waitDisconnect()` | a connection or its end, 5 s |
| `onRequest()`, `onMessage()`, `onEvent()`, `onConnection()`, `onDisconnect()` | nothing |

Change the limit with `.timeout(ms)`.

### Calls in Any Order

A wait step also accepts what arrived before it began, in the same test case. So the order of the steps does not matter when a system calls two others at the same time:

<!-- snippet
interface StockApi {
  reserve: { request: { method: 'POST'; path: '/reserve' }; response: { code: 200 } };
}
interface PaymentApi {
  pay: { request: { method: 'POST'; path: '/pay' }; response: { code: 200 } };
}
interface ShopApi {
  order: { request: { method: 'POST'; path: '/orders' }; response: { code: 201 } };
}
const stock = new Server('stock', { protocol: new HttpProtocol<StockApi>(), listenAddress: { host: 'localhost', port: 4001 } });
const payment = new Server('payment', { protocol: new HttpProtocol<PaymentApi>(), listenAddress: { host: 'localhost', port: 4002 } });
const shop = new Client('shop', { protocol: new HttpProtocol<ShopApi>(), targetAddress: { host: 'localhost', port: 8080 } });
-->

```typescript
const order = testCase('an order reserves and pays', (test) => {
  test.use(shop).request('order', { method: 'POST', path: '/orders' });

  // The shop sends both at once. Each may be the first
  test.use(stock).waitRequest('reserve', { method: 'POST', path: '/reserve' }).mockResponse(() => ({ code: 200 }));
  test.use(payment).waitRequest('pay', { method: 'POST', path: '/pay' }).mockResponse(() => ({ code: 200 }));

  test.use(shop).onResponse('order').assert((res) => res.code === 201);
});
```

- **What the system sees.** `waitRequest()` of a `Server`, and `waitMessage()` and `waitEvent()` of an `AsyncServer`, run their handlers when the message arrives. The system gets the real answer at once and does not wait for the step. A check that fails is reported when the step runs. All other wait steps keep the message and run their handlers with the step.
- **Which message a step gets.** One message is for one wait step: the first one in the test case that accepts it and has none yet. Two steps for equal calls need two calls and get them in the order of their arrival. The same goes for connections and their ends. Only a [response](#responses) is for all steps of its request.
- **What does not count.** Messages from before the test case or after it. A server cannot tell which test case caused a request: when a late one of an earlier test case may arrive, use a matcher. For test cases that run at the same time see [below](#test-cases-in-parallel).

### Strict Order

When the order is what you test, set `strictOrder: true`. Then the step fails with `ERR_STRICT_ORDER` if its message arrived before the step began:

```typescript
const paysLast = testCase('pays only after the reservation', (test) => {
  test.use(shop).request('order', { method: 'POST', path: '/orders' });

  test.use(stock).waitRequest('reserve', { method: 'POST', path: '/reserve' })
    .delay(100)
    .mockResponse(() => ({ code: 200 }));
  test.use(payment).waitRequest('pay', { method: 'POST', path: '/pay', strictOrder: true })
    .mockResponse(() => ({ code: 200 }));
});
```

All wait steps have the option, `waitResponse()` in its second argument: `waitResponse('order', { strictOrder: true })`. The `on...` steps have no order and do not take it. After a request with [`retry()`](/guide/polling-and-retry) it always fails, because such a request ends only with its response.

### Rules

- A test case ends when its last step has ended. It then gives handlers that are still running up to 1 s, but it does not wait for messages that have not arrived. End with a `wait...` step when a message has to arrive.
- A wait step stands after the step that causes its message, also without `strictOrder`. If it stands before it, the test case times out with `ERR_WAIT_TIMEOUT`, and the text names that step.
- The text of `ERR_WAIT_TIMEOUT` also lists what arrived instead and the hook that came nearest.
- `timeout` of the [scenario](/guide/test-lifecycle#time-limits) limits the whole test case.

## Responses

A `Client` knows to which request a response belongs. `onResponse('getUser')` takes the response of the oldest `request('getUser', ...)` before it that no other step has taken. When all requests have a step, it takes the latest one: two `onResponse()` or `waitResponse()` steps after one request check the same response. Give both the same `traceId` as the last argument to choose the request yourself:

```typescript
const twoUsers = testCase('two users', (test) => {
  const api = test.use(client);

  api.request('getUser', { method: 'GET', path: '/users/1' }, 'first');
  api.request('getUser', { method: 'GET', path: '/users/2' }, 'second');

  api.onResponse('getUser', 'second').assert('user 2', (res) => res.code === 200);
  api.onResponse('getUser', 'first').assert('user 1', (res) => res.code === 200);
});
```

A step for a response without a request before it throws `ERR_RESPONSE_WITHOUT_REQUEST`. A request that fails and has no step for its response fails the test case.

## Test Cases in Parallel

`run(a, b)` runs test cases at the same time against the same components, `run([a, b])` one after another.

| Component | In parallel |
|---|---|
| `Client` | Each test case sees only its own responses |
| `Subscriber` | Each test case has its own subscription and gets all messages of its topics, also those that another one publishes. Tell them apart with a matcher |
| `Server`, `AsyncServer` | A message carries no name of a test case. When hooks of two test cases match it, both fail with `ERR_OVERLAPPING_MOCK` |
| `AsyncClient` | Has one connection, and a second `connect()` fails with `ERR_ALREADY_CONNECTED`. Give each test case a client of its own |

Give the hooks matchers that only their own messages pass, for example by a user id, use one server for each test case, or run the test cases one after another. Mocks in `init()` serve all test cases.
