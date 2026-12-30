# @testurio/browser

Steps in a web page for [Testurio](https://github.com/udamir/testurio), on top of [Playwright](https://playwright.dev): test a page together with the services behind it.

## Installation

```bash
npm install @testurio/browser playwright --save-dev
npx playwright install chromium
```

## Usage

```typescript
import { Browser, definePage, role } from '@testurio/browser';
import { TestScenario, testCase } from 'testurio';

const browser = new Browser('browser', {
  targetAddress: { host: 'localhost', port: 4000 },
});

const checkout = definePage({
  path: '/checkout',
  elements: {
    amount: (page) => page.getByLabel('Amount'),
    pay: role('button', { name: 'Pay' }),
    status: (page) => page.locator('#status'),
  },
});

const scenario = new TestScenario({ name: 'Shop', components: [browser] });

const pays = testCase('pays an order', (test) => {
  const ui = test.use(browser).page(checkout);

  ui.open().fill('amount', '10').click('pay').expect('status').toHaveText('Paid');
});

const result = await scenario.run(pays);
if (!result.passed) process.exitCode = 1;
```

A wrong element name, or an action that does not fit its kind, does not compile. A failed test case has a picture of its page.

See the [guide](https://udamir.github.io/testurio/guide/browser) for proxies, mocks, login and dialogs, and the [API reference](https://udamir.github.io/testurio/api/browser).

## License

MIT
