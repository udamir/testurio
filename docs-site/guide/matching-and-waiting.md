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

It runs once, when the message arrives. That can be before the step begins, so compare with values that the test knows from the start. Compare with the answer of an earlier step in `.assert()`: the checks of a wait step run with the step.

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

| Step | Waits for | A message that arrived before the step began |
|---|---|---|
| `onResponse()` | the response, 5 s | is accepted |
| `waitResponse()` | the response, 5 s | fails with `ERR_STRICT_ORDER` |
| `waitRequest()` | a request, 5 s | fails with `ERR_STRICT_ORDER` |
| `waitMessage()`, `waitEvent()`, `waitDisconnect()` | a message, 5 s | fails with `ERR_STRICT_ORDER`, with a `matcher` it is accepted |
| `waitConnection()` | a connection, 5 s | fails with `ERR_STRICT_ORDER` |
| `waitMessage()`, `waitMessageFrom()` of a `Subscriber` | a message, 5 s | is accepted |
| `onRequest()`, `onMessage()`, `onEvent()`, `onDisconnect()` | nothing | is handled when it arrives |

Change the limit with `.timeout(ms)`.

- A test case ends when its last step has ended. It then gives handlers that are still running up to 1 s, but it does not wait for messages that have not arrived. End with a `wait...` step when a message has to arrive.
- A wait step stands after the step that causes its message. If it stands before it, the test case times out with `ERR_WAIT_TIMEOUT`, and the text names that step.
- The text of `ERR_WAIT_TIMEOUT` also lists what arrived instead and the hook that came nearest.
- `timeout` of the [scenario](/guide/test-lifecycle#time-limits) limits the whole test case.

## Responses

A `Client` knows to which request a response belongs. `onResponse('getUser')` takes the response of the oldest `request('getUser', ...)` before it that no other step has taken. Give both the same `traceId` as the last argument to choose the request yourself:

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
