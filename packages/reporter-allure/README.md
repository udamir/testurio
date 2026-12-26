# @testurio/reporter-allure

Allure reporter for [Testurio](https://github.com/udamir/testurio) - converts test results to Allure-compatible format for interactive HTML reports.

## Installation

```bash
npm install @testurio/reporter-allure
# or
pnpm add @testurio/reporter-allure
```

## Usage

### Basic Usage

```typescript
import { Client, HttpProtocol, TestScenario, testCase } from 'testurio';
import { AllureReporter } from '@testurio/reporter-allure';

const client = new Client('api', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const scenario = new TestScenario({ name: 'User API', components: [client] });
scenario.addReporter(new AllureReporter({ resultsDir: 'allure-results' }));

const health = testCase('Service is healthy', (test) => {
  const api = test.use(client);

  api.request('health', { method: 'GET', path: '/health' });
  api.onResponse('health').assert((res) => res.code === 200);
});

const result = await scenario.run(health);
if (!result.passed) process.exitCode = 1;
```

### With Metadata (BDD Hierarchy)

```typescript
const getUser = testCase('Get user by ID', (test) => {
  const api = test.use(client);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert((res) => res.code === 200);
})
  .id('TC-001')
  .epic('User Management')
  .feature('User API')
  .story('Get User')
  .severity('critical')
  .tags('api', 'smoke', 'regression')
  .issue('BUG-123')
  .description('Verifies that user can be retrieved by ID');
```

### Full Configuration

```typescript
scenario.addReporter(
  new AllureReporter({
    // Output location
    resultsDir: './reports/allure-results',

    // Environment info (shown in report)
    environmentInfo: {
      'Node.js': process.version,
      'OS': process.platform,
      'Environment': 'CI',
      'Build': process.env.BUILD_NUMBER || 'local',
    },

    // Default labels for all tests
    labels: [
      { name: 'owner', value: 'team-api' },
      { name: 'layer', value: 'integration' },
    ],

    // Link patterns
    tmsUrlPattern: 'https://testrail.example.com/index.php?/cases/view/{id}',
    issueUrlPattern: 'https://jira.example.com/browse/{id}',

    // Default BDD hierarchy
    defaultEpic: 'E-Commerce Platform',
    defaultFeature: 'API',

    // Attach the payloads of the steps
    includePayloads: true,
  })
);
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `resultsDir` | `string` | `"allure-results"` | Output directory for Allure results |
| `environmentInfo` | `Record<string, string>` | - | Environment info written to `environment.properties` |
| `labels` | `Label[]` | - | Default labels applied to all test cases |
| `tmsUrlPattern` | `string` | - | URL pattern for TMS links (use `{id}` placeholder) |
| `issueUrlPattern` | `string` | - | URL pattern for issue links (use `{id}` placeholder) |
| `defaultEpic` | `string` | - | Default epic for all tests |
| `defaultFeature` | `string` | - | Default feature for all tests |
| `includePayloads` | `boolean` | `false` | Attach the request, response and message payloads of the steps |

A wrong or unknown option throws an error with the code `ERR_INVALID_OPTION`.

### Payload Capture (`includePayloads`)

Every payload is written once, as an attachment of its step: a string as text, bytes as they are, everything else as JSON. Values that JSON does not know, such as a `BigInt` or a circular reference, are written as text. Secrets (passwords, tokens, cookies, authorization headers, private keys) are replaced by `***`.

Payloads per component:

- **`Client`** — `request` on `request` step, `response` on `onResponse` / `waitResponse`
- **`Server`** — `request` + `response` on `onRequest` / `waitRequest` (response from mock handler or proxied call)
- **`AsyncClient`** — `message` on `sendMessage`, `onEvent`, `waitEvent`; `payload` on `connect` (when params provided)
- **`AsyncServer`** — `message` on `onMessage`, `waitMessage`, `sendEvent`, `broadcast`
- **`Publisher`** — `message` on `publish` / `publishBatch`
- **`Subscriber`** — `message` on `onMessage` / `waitMessage`
- **`DataSource`** — `request` (description or `callback.toString()`) + `response` (callback return value) on `exec`

### Statuses

| Allure status | Meaning |
|---------------|---------|
| `passed` | No error. Warnings of the test case are listed in its description. |
| `failed` | A check did not pass: `assert()`, `expect()` or a schema |
| `broken` | Any other error, for example a timeout, a refused connection or a component that did not start |
| `skipped` | A step that did not run because of an earlier error |

### History

Allure finds the earlier results of a test case by the names of its scenario and of the test case. Test cases with the same name in one scenario are told apart by their order.

### Assertions

Each `.assert()` is a step of its own below the step it belongs to, with its description, status and error.

If the files cannot be written, the run ends as it would without the reporter, and its result has a `WARN_REPORTER_FAILED` warning.

## Generating Reports

```bash
npx allure-commandline serve allure-results
```

## Output Files

The reporter generates the following files in the results directory:

- `{uuid}-result.json` - Individual test result for each test case
- `{uuid}-container.json` - Container grouping test cases from a scenario
- `environment.properties` - Environment information (when configured)
- `{uuid}-attachment.{ext}` - Payload attachments (with `includePayloads`)

## License

MIT
