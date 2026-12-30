# Browser

`Browser` tests a web page together with the services behind it: click in the page, look at the request in a proxy, answer it with a mock, and check the page. The steps are those of [Playwright](https://playwright.dev).

```bash
npm install @testurio/browser playwright --save-dev
npx playwright install chromium
```

With an installed Chrome the second command is not needed, see [`launch`](/api/browser#options).

A browser that has not started after 30 s is an error. `launch: { timeout: 60_000 }` changes this limit, `0` switches it off. When a test calls `scenario.run()` itself, the limit of its test runner counts too: `testTimeout` of Vitest is 5 s by default, and ends the test before the reason is known.

## A First Test

```typescript
import { Browser, definePage, role } from '@testurio/browser';
import { HttpProtocol, Server, TestScenario, testCase } from 'testurio';

interface ShopApi {
  createOrder: {
    request: { method: 'POST'; path: '/api/orders'; body: { amount: number } };
    response: { code: 201; body: { id: string } };
  };
}

const createOrder = { method: 'POST', path: '/api/orders' } as const;

// The page is opened at the proxy, which passes everything on to the shop
const gateway = new Server('gateway', {
  protocol: new HttpProtocol<ShopApi>(),
  listenAddress: { host: 'localhost', port: 5000 },
  targetAddress: { host: 'localhost', port: 4000 },
});

const browser = new Browser('browser', {
  targetAddress: { host: 'localhost', port: 5000 },
});

const checkout = definePage({
  path: '/checkout',
  elements: {
    amount: (page) => page.getByLabel('Amount'),
    pay: role('button', { name: 'Pay' }),
    status: (page) => page.locator('#status'),
    row: (page, id: string) => page.getByTestId(`row-${id}`),
  },
});

const pays = testCase('pays an order', (test) => {
  const ui = test.use(browser).page(checkout);

  ui.open().fill('amount', '10').click('pay');

  test
    .use(gateway)
    .onRequest('createOrder', createOrder)
    .assert('the amount of the page', (req) => req.body.amount === 10)
    .mockResponse(() => ({ code: 201, body: { id: 'P-1' } }));

  ui.expect('status').toHaveText('Paid P-1').expect(['row', 'P-1']).toBeVisible();
});

const scenario = new TestScenario({ name: 'Shop', components: [gateway, browser] });
```

A chain and single lines mean the same: `ui.open(); ui.fill('amount', '10'); ui.click('pay');`.

## Pages

`definePage()` names the elements of a page once, for all tests. An element is a function that gets the `page` of Playwright and returns one of [its locators](https://playwright.dev/docs/locators).

- **Parameters:** an element with parameters is used as a list, `ui.click(['row', 'P-1'])`. A path can be a function too: `path: (id: string) => '/orders/' + id`, then `ui.open('P-1')`.
- **Kinds of elements:** `role('button', { name: 'Pay' })` finds an element by its role, and its type knows what a button cannot do. `ui.fill('pay', '10')` does not compile.
- **Parts of a page:** a header that many pages have needs no `path`. It has no `open()`.

## Actions

Every action of a Playwright locator is a step: `click`, `fill`, `press`, `check`, `selectOption`, `setInputFiles` and so on. The element comes first, then the arguments of Playwright, for example `ui.click('pay', { timeout: 20_000 })`.

A value that an earlier step has found is given as a function, which is called when the step runs:

```typescript
let code = '';

const useCode = testCase('uses a code', (test) => {
  const ui = test.use(browser).page(checkout);

  ui.open()
    .innerText('status')
    .assert('has a code', (text) => {
      code = text;
    });
  ui.fill('amount', () => code);
});
```

An action that reads a value, such as `innerText()`, goes on with `assert()`, or with `retry()` to read again while the function returns `true`.

## Checks

`expect('status')` has the matchers of Playwright. They wait until the page is as expected. `expect()` without a name checks the page itself:

```typescript
const checks = testCase('shows the order', (test) => {
  const ui = test.use(browser).page(checkout);

  ui.open().expect().toHaveURL('/checkout').expect('pay').toBeEnabled().expect('status').not.toHaveText('Paid');
});
```

`expect('status')` without a matcher checks nothing, so its step fails with [`ERR_NO_MATCHER`](/api/errors#err_no_matcher).

## Everything Else

`run()` gives the objects of Playwright. What the function returns goes to `assert()` with its type:

```typescript
const own = testCase('has three orders', (test) => {
  const ui = test.use(browser);

  ui.page(checkout).open();
  ui.run('count the orders', ({ page }) => page.getByRole('listitem').count()).assert('three', (count) => count === 3);
});
```

An action or a check inside has the limit of the component, the function as a whole only with `.timeout(ms)`. What it started goes on after the end of the test case, unless it gets the `signal`: `page.click('#pay', { signal })`.

## Login

Each test case has a new page with its own cookies and storage. What `init()` leaves there is the start of every test case, so a login is written once:

```typescript
const login = definePage({
  path: '/login',
  elements: {
    user: (page) => page.getByLabel('User'),
    password: (page) => page.getByLabel('Password'),
    signIn: role('button', { name: 'Sign in' }),
  },
});

const signedIn = new TestScenario({ name: 'Shop', components: [gateway, browser] }).init((test) => {
  test
    .use(browser)
    .page(login)
    .open()
    .fill('user', 'anna')
    .fill('password', 'secret')
    .click('signIn')
    .expect()
    .toHaveURL('/');
});
```

Cookies, local storage and IndexedDB are copied. Session storage is not. The page of `init()` is closed before the first test case.

## Dialogs and Errors of the Page

A page opens dialogs and throws errors on its own, so they have hooks. Register them before the step that causes them:

```typescript
const removes = testCase('asks before it removes', (test) => {
  const ui = test.use(browser);

  ui.onDialog({ matcher: ({ type }) => type === 'confirm' })
    .assert('names the order', ({ message }) => message.includes('P-1'))
    .accept();
  ui.onPageError({ matcher: ({ message }) => message.includes('analytics') });

  ui.page(checkout).open().click(['row', 'P-1']);
});
```

The first hook that matches answers a dialog, those of the test case before those of `init()`. Without `accept()` it is dismissed.

What no hook takes is a [warning](/guide/errors-and-warnings#warnings): the test case passes, except with `failOnWarnings`. In `init()` and `stop()` it is a warning of the scenario.

At the end of a test case testurio takes what the last step has caused at once. What the page does later, after a timer or an answer of a server, is not seen: check something that the page shows then.

## Which Requests testurio Sees

testurio sees a request of the page only when it goes to one of its proxies or mocks.

| The page calls | What to do |
|---|---|
| Its own address, `fetch('/api/orders')` | Nothing, `targetAddress` is the proxy. For a frontend and an API on two ports, put one proxy or the dev server before both |
| An API at an address from a script or the config of the page | Set the address of a second proxy before `open()`, in each test case |
| An API at a fixed port that is built into the page | Let the proxy listen on this port, and the API on another one |
| A foreign host, for example a payment page | testurio does not see it. When the page ends there, the warning is [`WARN_PAGE_LEFT`](/api/errors#warn_page_left) |

For the second case, with a page that reads `window.API_URL`:

```typescript
const api = new Server('api', {
  protocol: new HttpProtocol<ShopApi>(),
  listenAddress: { host: 'localhost', port: 5001 },
  targetAddress: { host: 'localhost', port: 4001 },
});

const twoPorts = testCase('calls the API through a proxy', (test) => {
  const ui = test.use(browser);

  ui.run('address of the API', ({ page }) =>
    page.addInitScript(`window.API_URL = 'http://localhost:${api.address.port}'`)
  );
  ui.page(checkout).open();
});

const shop = new TestScenario({ name: 'Shop', components: [gateway, api, browser] });
```

It does not work in `init()`: scripts are not copied to the pages of the test cases.

## Test Cases at the Same Time

Test cases have separate pages, but one proxy gets the requests of all of them. `sent` is a matcher for the requests of the own page:

```typescript
const parallel = testCase('pays in parallel', (test) => {
  const ui = test.use(browser);

  ui.page(checkout).open().fill('amount', '10').click('pay');

  test
    .use(gateway)
    .waitRequest('createOrder', { ...createOrder, matcher: ui.sent })
    .mockResponse(() => ({ code: 201, body: { id: 'P-2' } }));
});
```

It looks for a cookie that each page has. The cookie reaches only the address of the page: a request to another host does not have it, one to another port only with `credentials: 'include'`, and the requests of the services behind the proxy never. Use a value of the test there, or a proxy and a `Browser` for each test case.

Each test case has a page and each test file a browser, which need memory and time. On a small CI machine run one test file after the other, as [`testurio run`](/guide/test-runner) does without `--parallel`.

## Pictures and Traces

A failed test case has a picture of its page in `attachments` of the result, taken before `after()`. The output of [Vitest](/guide/test-runner) names the file, and [Allure](/api/reporter-allure) shows it. The files are in `.testurio/browser`, and those of testurio are removed after a day.

::: warning
Password fields show dots. Everything else on the page is readable in the picture, also in a public report. `withoutScreenshots: true` switches pictures off.
:::

`trace: true` also keeps a [trace](https://playwright.dev/docs/trace-viewer) of a failed test case: `npx playwright show-trace <file>`. It has typed passwords and cookies in clear text.

## Passwords

Text that `fill()` and `pressSequentially()` have typed is not in the name of a step and not in the error of this step. What was typed into a password is `***` in all errors and warnings of this browser until the scenario ends, also in an address, in the text of a dialog, and when it was typed in `init()`. The functions of the test get the real value.

A password is

- an element whose name ends with `password`, `passwd`, `passphrase`, `secret`, `token` or `apiKey`, such as `userPassword`. `passwordInput`, `pass` and `pin` are no such names,
- a field that is `type="password"` after the text was typed, whatever its name is.

What stays readable:

- A password with less than six characters may be a part of a normal word. It is hidden only where it stands alone: in quotes, or as the value of a query.
- Other components do not know what was typed: a second `Browser`, or a proxy whose failed check shows the body of the request.
- A field that the page has made readable before the text was typed counts only by its name.
- testurio does not know what own code in `run()` types. Only the log of Playwright about it is clean.

## Forms and Redirects behind a Proxy

The shop gets its own address as `Host`, and the page sends the address of the proxy as `Origin`. A framework that compares them refuses the form with 403, and a redirect to an absolute address leaves the proxy: [`WARN_PAGE_LEFT`](/api/errors#warn_page_left). `keepHost` passes the `Host` of the page on:

```typescript
const keeping = new Server('gateway', {
  protocol: new HttpProtocol<ShopApi>({ keepHost: true }),
  listenAddress: { host: 'localhost', port: 5000 },
  targetAddress: { host: 'localhost', port: 4000 },
});
```

Without the option, hooks of the proxy correct single requests and answers:

```typescript
import type { HttpHeaders } from 'testurio';

interface FormApi {
  send: {
    request: { method: 'POST'; path: '/send'; headers?: HttpHeaders };
    response: { code: 302; headers?: HttpHeaders };
  };
}

const forms = new Server('forms', {
  protocol: new HttpProtocol<FormApi>(),
  listenAddress: { host: 'localhost', port: 5002 },
  targetAddress: { host: 'localhost', port: 4000 },
});
const formBrowser = new Browser('form-browser', { targetAddress: { host: 'localhost', port: 5002 } });

const form = definePage({ path: '/form', elements: { send: role('button', { name: 'Send' }) } });

const sends = testCase('sends a form', (test) => {
  const send = { method: 'POST', path: '/send' } as const;

  test
    .use(forms)
    .onRequest('send', send)
    .proxy((req) => ({ ...req, headers: { ...req.headers, origin: 'http://localhost:4000' } }));
  test
    .use(forms)
    .onResponse('send', send)
    .proxy((res) => ({ ...res, headers: { ...res.headers, location: '/thanks' } }));

  test.use(formBrowser).page(form).open().click('send').expect().toHaveURL('/thanks');
});
```

A WebSocket of the page goes through the proxy unchanged. An event stream [does not work](/guide/limits#browser).

## Not Included

| Not included | Instead |
|---|---|
| Steps in a second tab or a popup | `run()` with `context.waitForEvent('page')`. A second user is a second `Browser` |
| Dragging one element to another, code in the page, downloads, clipboard | `run()`. Files are dropped with `ui.drop('area', { files })` |
| Mocks with `page.route()` | A mock `Server` |
| Comparing pictures, `toMatchAriaSnapshot()`, video, mobile devices | [Playwright Test](https://playwright.dev/docs/intro) |
| Tests of the page alone, or of one component | Playwright Test |
| Steps for failed requests and the console of the page | A proxy sees the requests. For the console `run()` |

testurio itself is tested with Chromium and Chrome only. `browser: 'firefox'` and `browser: 'webkit'` are passed on to Playwright.
