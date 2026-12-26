# Known Limits

## All Protocols

- The start of a component has no limit of its own. The connection timeout of its protocol or adapter applies, for example `connectionTimeoutMillis` of PostgreSQL. A step or a stop that hangs is ended by `timeout` and `stopTimeout` of the [scenario](/guide/test-lifecycle#time-limits).
- A proxy with a function as `targetAddress` that leads back to itself is not found before the start. Such a ring ends with the timeout of the test case.
- A topic of a message queue is a string of your topic type. Patterns are resolved by the broker, see [RabbitMQ](/api/adapter-rabbitmq) and [Redis](/api/adapter-redis).

## Vitest

With [`@testurio/vitest`](/guide/test-runner):

- `test()`, `test.describe()` and `scenarioTest()` have to be called while the file is loaded, not in a test or in a promise that nobody awaits.
- `scenarioTest()` has to be called in the test file, not in a module that several files import.
- Ctrl+C in `vitest run` ends the process without `after()` and `stop`, in `testurio run` it does not, see [Ctrl+C](/guide/test-runner#ctrl-c).
- A component with `lifetime: 'run'` needs one process: one project for the files that use it, and one environment, see [Several Test Files](/guide/kept-components#several-test-files).
- The reporters of [`TesturioReporter`](/api/vitest#testurioreporter) get the results of testurio only. Ordinary tests in Allure need [a run of their own](/api/reporter-allure#ordinary-tests-of-vitest).
- With the reporter `blob` the payloads of all test files stay in memory until the end of the run, because Vitest writes them into its file then.
- Ctrl+C in `testurio run` ends ordinary tests of Vitest at once, without `afterAll()`, and test files that call `scenario.run()` themselves without `after()` and `stop()`.
- With `testurio run --watch` a changed `testurio.config.ts` counts after a new start.
- `expect.requireAssertions` in the config of Vitest counts only its own `expect()`. A test without one fails, also when all checks of testurio have passed.
- `toMatchSnapshot()` of Vitest does not work in test cases that run at the same time.
- **Editors:** a config in a variable, `scenarioTest(config)`, shows an entry `config` that is no test. Write the object into the call.
- **Editors:** `testCase()` with `scenarioTests()` has its own button only in the same file. When it stands outside of the `describe()`, the first click runs nothing.

## HTTP

- HTTP/1.1 only.
- Redirects are returned, not followed.
- Compressed bodies are not decoded. Without your own `Accept-Encoding` header servers normally send none.
- An address has no base path. Write the whole path in the requests and routes.
- A path template is recognised in a schema object with one literal, `z.object({ path: z.literal('/users/{id}') })`, but not inside a `z.union()`.
- A request schema that refuses unknown fields, such as `z.strictObject()`, also refuses the `timeout` of a request. Add `timeout: z.number().optional()` to it. This also applies to gRPC.

## gRPC

- A stream proxy does not pass on the initial metadata of the backend, nor the trailers of a stream that ends with `OK`.
- A unary proxy forwards the methods of one service: `serviceName`, or the first one of the `.proto` files.
- The key `false` of a `map<bool, ...>` is sent as `true`. This comes from protobufjs and also applies to `@testurio/codec-protobuf`.
- Text metadata that is sent twice under one name arrives as one text, joined with a comma. Values of names that end with `-bin` stay separate.

## Generated Schemas

- `z.number()` refuses `NaN` and `Infinity`. A `double` or `float` of a `.proto` file with such a value fails the validation. Switch it off for the component with `validation`, or change the generated schema.

## Kafka

- With a shared `groupId` each message reaches only one of the subscribers, and which one is not defined. Leave `groupId` out unless the test is about consumer groups.
