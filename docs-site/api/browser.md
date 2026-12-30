# @testurio/browser

Steps in a web page, on top of Playwright. The guide is in [Browser](/guide/browser).

```bash
npm install @testurio/browser playwright --save-dev
npx playwright install chromium
```

`playwright` is a peer dependency, `^1.64.0`. Have one version of it in the project.

## Browser

```typescript
import { Browser } from '@testurio/browser';

const browser = new Browser('browser', {
  targetAddress: { host: 'localhost', port: 5000 },
  launch: { channel: 'chrome' },
  context: { locale: 'de-DE', viewport: { width: 1280, height: 720 } },
});
```

### Options

| Option | Default | Description |
|---|---|---|
| `targetAddress` | — | Where the page is: a proxy or the system itself. `{ host, port, tls? }`, or a function that returns it |
| `browser` | `"chromium"` | Or `"firefox"`, `"webkit"` |
| `launch` | — | [Options of Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-launch) for the browser. `channel: 'chrome'` takes the installed Chrome, `headless: false` shows it. `timeout` limits the start in ms: `30000` by default, `0` for no limit |
| `context` | — | [Options of Playwright](https://playwright.dev/docs/api/class-browser#browser-new-context) for each test case, such as `viewport`, `locale`, `ignoreHTTPSErrors` |
| `timeout` | `10000` | Limit of one action, check or navigation in ms. `0`: no limit. While a debugger is attached there is none |
| `trace` | `false` | Keep a trace of a failed test case. It has passwords and cookies in clear text |
| `withoutScreenshots` | `false` | Take no picture when a test case fails |
| `outputDir` | `".testurio/browser"` | Folder of the pictures and traces |
| `lifetime` | `"scenario"` | When the browser is closed, see [Keep Components Running](/guide/kept-components). Each test case has a new page in any case |

### Steps

`test.use(browser)` returns

| Member | Description |
|---|---|
| `page(definition)` | The steps of a page |
| `run(description, function)` | Own code with `{ page, context, expect, signal }`. Goes on with `assert()` and `timeout(ms)` |
| `onDialog({ matcher? })` | Hook for dialogs: `assert()`, then `accept(text?)` or `dismiss()` |
| `onPageError({ matcher? })` | Hook for errors that the page throws: `assert()` |
| `sent` | Matcher for the hooks of a server: only requests that the page of this test case has sent |

### Hidden Texts

- `fill()` and `pressSequentially()`: the text is not in the name of the step and not in its error.
- Elements whose name ends with `password`, `secret`, `token` and the like, and fields with `type="password"`: the text is `***` in all errors and warnings of this browser until the scenario ends. A check of such an element shows neither value.
- Fewer than six characters: hidden only in quotes or as the value of a query.

See [Passwords](/guide/browser#passwords).

## definePage

`definePage({ path?, elements })` describes a page. `path` is a text or a function that returns one, `elements` are functions `(page, ...params) => Locator`.

The steps of a page are

| Step | Description |
|---|---|
| `open(...params)` | Go to `path`, with the parameters of its function. Only with a `path` |
| `click(element, options?)`, `fill(element, value)`, ... | The actions of a [locator](https://playwright.dev/docs/api/class-locator) |
| `innerText(element)`, `getAttribute(element, name)`, ... | Read a value, then `assert()` or `retry()` |
| `expect(element)` | The [matchers of a locator](https://playwright.dev/docs/api/class-locatorassertions), also behind `not` |
| `expect()` | The [matchers of a page](https://playwright.dev/docs/api/class-pageassertions) |

An argument can be a function that returns the value when the step runs. Only options are plain objects.

These are left out. [`run()`](/guide/browser#everything-else) has them:

- code in the page: `evaluate`, `evaluateAll`, `evaluateHandle`, `waitForFunction`,
- what looks only once: `isVisible` and all others with `is`, `count`, `all`, `allInnerTexts`, `allTextContents`. Use `expect()`,
- `dragTo`, `screenshot`, `toHaveScreenshot`, `toMatchAriaSnapshot`, `toHaveJSProperty`.

## role

`role(name, options?)` is an element found with [`getByRole`](https://playwright.dev/docs/api/class-page#page-get-by-role). Actions that do not fit are compile errors for `button`, `link`, `checkbox` and `radio`.

A button, checkbox or radio that is `contenteditable` can be typed into. Write it as `(page) => page.getByRole('button')`.
