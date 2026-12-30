---
name: testurio
description: Write, extend, review and debug integration and end-to-end tests with testurio (TypeScript) for real services, mocks and proxies over HTTP, gRPC, WebSocket and TCP, message queues, databases and web pages (@testurio/browser). Use it whenever a project has testurio or @testurio/* in package.json, or a file imports testurio, and a test, mock, contract check, test failure or update of testurio is involved, even if the user only says "add a test for this endpoint" or "why is this test red". Not for unit tests of single functions.
license: MIT
---

# Tests with testurio

A green test is worth something only if it turns red when the system is wrong. testurio cannot always see that a check is missing. This skill has what the compiler and the docs do not tell you.

## Where to look up the API

1. The installed version is in `node_modules/testurio/package.json`, its exact API in the types: `node_modules/testurio/dist/*.d.ts`, and the same for `@testurio/*`.
2. Guides and examples: Context7, library `/udamir/testurio`, or https://udamir.github.io/testurio/.
3. Context7 can be behind the installed version. When they differ, the types are right. Let `tsc` decide, and do not guess names or silence it with `any` or `as`.

## Workflow

1. **Look first:** `testurio.config.ts`, `vitest.config.ts` and one existing test. Follow their style.
2. **Take the expected behaviour from the specification, docs or ticket.** Read the code for addresses, routes and settings, not for expected values: a test that copies a bug protects it. If the code and the specification disagree, tell the user.
3. **Take the types from the specification** if there is an OpenAPI or `.proto` file: `npx testurio generate api.yaml` (from `@testurio/cli`), then `new HttpProtocol({ schema: operations })`. Do not edit the result.
4. **List the cases:** the normal case with exact values, each limit from both sides, each refusal, each dependency that fails, and what must *not* happen.
5. **Write**, then run `npx tsc --noEmit` and `npx testurio run <file>`. `--verbose` shows every message.
6. **Prove the tests**, see the end.

## Shape of a test

```typescript
describe('Orders', () => {
  const test = scenarioTest({ components: [pricing, orders], timeout: 15_000, failOnWarnings: true });

  test('the total is price times quantity', (t) => {
    t.use(orders).request('createOrder', { method: 'POST', path: '/orders', body: { sku: 'book-1', quantity: 3 } });

    t.use(pricing) // a mock Server
      .waitRequest('quote', { method: 'POST', path: '/quotes' })
      .assert('asks for this order', (req) => { expect(req.body).toEqual({ sku: 'book-1', quantity: 3 }); })
      .mockResponse(() => ({ code: 200, body: { unitPrice: 9.5 } }));

    t.use(orders).onResponse('createOrder').assert('has the total', (res) => {
      expect(res.code).toBe(201);
      if (res.code === 201) expect(res.body.total).toBe(28.5);
    });
  });
});
```

`scenarioTest` is from `@testurio/vitest`, `expect` from `testurio`. The path is client → real service → mocks of its neighbours. A client that talks directly to a mock tests only itself.

To start the service with the address of a mock, give the mock `port: 0`, give both components `lifetime: 'file'`, and make `targetAddress` of the client an async function that starts the process or container with `mock.address.port`, waits until it is ready and returns its address. Stop it in `afterAll`.

## Mistakes that stay green

- **A request without `onResponse()`.** Nobody looks at the answer: a 500 or a body against the schema passes, also with `failOnWarnings`. Give every request a response step that checks the code and the values.
- **`onRequest()` / `onMessage()` for a call that must happen.** If it never comes, that is only a warning. Use `waitRequest()` / `waitMessage()`, and keep `on...` for calls that may happen.
- **No `failOnWarnings: true`.** Unused mocks and calls that nobody mocked pass without it. With it, "must not call pricing" is simply a test without a mock for pricing.
- **An assertion that returns nothing:** `(res) => { res.code === 200; }`. Only a falsy result or an error fails. Return the value or use `expect()`.
- **A check only inside `if (res.code === 200)`.** Check the code first, then narrow.
- **A proxy with a schema** does not check the backend by itself. Add `t.use(proxy).onResponse('op').validate()`.
- **Weak values:** `total > 0`, the formula of the service again, or quantity 1, which hides a missing multiplication. Work out the exact value yourself.
- **`!==` on a field with a default or a conversion.** A schema only checks, it never changes the message: a missing field stays `undefined` and `"3"` stays text. For defaults and conversions write `.transform((m) => Schema.parse(m))`.

## Mistakes that cost time

- The test function only declares steps. It is not `async`, and nothing has a value between the steps. Keep a value from an answer in a variable inside of the test, and give the next request as a function: `request('getOrder', () => ({ ... }))`.
- A wait step stands **after** the step that causes its message. Early messages are not lost.
- A `matcher` runs when the message arrives, perhaps before such a variable is set. Match by values known from the start, and compare the rest in `.assert()`.
- `mockResponse()` ends the chain, so `.assert()` stands before it. Only the first mock of a route answers: for "503, then 200" write two `waitRequest()` steps.
- `.retry(fn)` goes on while `fn` returns `true`. Use it for polling, never `sleep`.
- Test cases in parallel share servers and topics. Match by a value that only this test uses.
- Queue messages have their content in `message.payload`, messages of WebSocket and TCP are the content itself.
- "Nothing was published" cannot be waited for. Cause a later message in the same order, and check that it is the first one that arrives.
- For an invalid request use a second client with `validation: { validateRequests: false }`.

## Web pages

Use `@testurio/browser` to test a page together with the requests behind it. For the page alone use Playwright Test.

```typescript
const checkout = definePage({
  path: '/checkout',
  elements: { amount: (page) => page.getByLabel('Amount'), pay: role('button', { name: 'Pay' }), status: (page) => page.locator('#status') },
});

test('pays an order', (t) => {
  const ui = t.use(browser).page(checkout);
  ui.open().fill('amount', '10').click('pay');
  t.use(gateway).waitRequest('createOrder', { method: 'POST', path: '/api/orders' })
    .assert('the amount of the page', (req) => req.body.amount === 10)
    .mockResponse(() => ({ code: 201, body: { id: 'P-1' } }));
  ui.expect('status').toHaveText('Paid P-1');
});
```

- `targetAddress` of the `Browser` is the **proxy**, not the app: testurio sees only requests that go through its own servers. Mock with a `Server`, not with `page.route()`.
- Check what the page shows, not only the request. End with an `expect`: what the page does after the last step is not seen.
- Register `onDialog()` and `onPageError()` before the step that causes them.
- In parallel use `matcher: t.use(browser).sent` (it is not on the page). Write a login once, in `init()`.
- A form refused with 403, or `WARN_PAGE_LEFT`, behind the proxy: `new HttpProtocol({ keepHost: true })`.

## Own steps

`testurio/extend` adds them. For steps that repeat, such as `login()`, use `withSteps(component, ...)`. For something that testurio does not have, such as a program or another protocol, use `defineComponent()`. Look for an existing `@testurio/*` package first.

## Updating testurio

Read the migration page of each version in between, in the docs. Run `tsc`, then `npx testurio generate` again, then the tests. Green is not enough: a check can compile and mean something else, so prove the tests that the migration page touches.

## When a test is red

`failed` is a check, `broken` is everything else. The message has a code, the step and often the fix.

- `ERR_WAIT_TIMEOUT`: the message was not sent, or the step stands before its cause. The text lists what arrived.
- `WARN_UNEXPECTED_MESSAGE`: a call without a mock, so a wrong path or a real surprise.
- `WARN_UNUSED_HOOK`: the service calls another address, or does not call at all.

Find out who is wrong before you change anything. Do not loosen a check, raise a timeout, add a retry or switch off validation to get green. If the service is wrong, keep the red test and report the bug.

## Prove the tests

Do this before you say that the tests are done. It finds most empty tests.

1. For each test, name one bug that must turn it red.
2. Put this bug into a **copy** of the service, or into the answer of a mock: a wrong value, a call left out or made twice, a wrong status, a limit moved by one. See the test fail **for this reason**.
3. Remove the copy, run everything again, and check with `git diff` that the service has not changed.

A test that stays green gets a better check, or it goes. Then report the cases, the bugs that they caught, what is not covered, and real bugs in the service.
