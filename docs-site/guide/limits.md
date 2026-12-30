# Known Limits

## All Protocols

- The start of a component has no limit of its own. The connection timeout of its protocol or adapter applies, for example `connectionTimeoutMillis` of PostgreSQL. A step or a stop that hangs is ended by `timeout` and `stopTimeout` of the [scenario](/guide/test-lifecycle#time-limits).
- A server cannot tell which test case caused a request. A late request of one test case can complete a wait step of the next one, unless a matcher refuses it.
- A proxy with a function as `targetAddress` that leads back to itself is not found before the start. Such a ring ends with the timeout of the test case.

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
- On macOS the watch mode, `testurio run --watch` and `vitest`, can stand still for a minute, at the start or after Ctrl+C, when the service of the system for file changes is slow. Set `server: { watch: { usePolling: true } }` in `vitest.config.ts`. A restart of the Mac may help too. The setting costs more CPU in large projects. The variable `CHOKIDAR_USEPOLLING` does not work on macOS.
- `expect.requireAssertions` in the config of Vitest counts only its own `expect()`. A test without one fails, also when all checks of testurio have passed.
- `toMatchSnapshot()` of Vitest does not work in test cases that run at the same time.
- **Editors:** a config in a variable, `scenarioTest(config)`, shows an entry `config` that is no test. Write the object into the call.
- **Editors:** `testCase()` with `scenarioTests()` has its own button only in the same file. When it stands outside of the `describe()`, the first click runs nothing.

## HTTP

- HTTP/1.1 only.
- Server-Sent Events and other endless answers do not work. A `Client` waits for the end of the body and fails with `ERR_REQUEST_TIMEOUT`, and a mock can only send a whole body. A proxy sends an answer on when it has all of it, so the other side gets no event.
- HTTP and WebSocket cannot share one port in a mock: an `AsyncServer` answers an ordinary request with the status 426. Put a router such as nginx before two components. A proxy with `HttpProtocol` passes a WebSocket on, but its hooks do not see the connection or its messages.
- A proxy passes a WebSocket on only with Node 24.9 or newer.
- Redirects are returned, not followed.
- Compressed bodies are not decoded. Without your own `Accept-Encoding` header servers normally send none.
- Received forms are not parsed: `multipart/form-data` arrives as bytes, `application/x-www-form-urlencoded` as text. See [Forms and Files](/examples/http#forms-and-files).
- A schema of a server checks what arrived. `z.instanceof(FormData)` refuses the bytes of a form: write `z.instanceof(FormData).or(z.instanceof(Uint8Array))`.
- A `ReadableStream` is sent as one body with a `Content-Length`, after it has been read to its end.
- `FormData` and `Blob` of jsdom cannot be sent, only those of Node.
- An address has no base path. Write the whole path in the requests and routes.
- A path template is recognised in a schema object with one literal, `z.object({ path: z.literal('/users/{id}') })`, but not inside a `z.union()`.
- A request schema that refuses unknown fields, such as `z.strictObject()`, also refuses the `timeout` of a request. Add `timeout: z.number().optional()` to it. This also applies to gRPC.

## Browser

With [`@testurio/browser`](/guide/browser):

- Event streams do not work through a proxy, see [HTTP](#http). The test case has the warning `WARN_PAGE_CONNECTION`. A stream that the page reads with `fetch()` has no warning.
- [`sent`](/guide/browser#test-cases-at-the-same-time) knows only requests to the address of the page.
- A dialog or an error that the page causes with a timer or after an answer, when the last step is over, is not reported.
- Ctrl+C in `vitest run` can leave the browser running: always with `pool: 'threads'`, and sometimes with the default pool, because Vitest can end its process before the browser is closed. This happens mostly on a busy machine. `testurio run` closes the browser. `kill -9` leaves it in all cases.
- A browser that does not react when it is closed is no error: testurio waits 2.5 s, and the browser can stay up to 30 s. If the run ends before that, it can stay until it reacts again. With a `stopTimeout` below 2.5 s it is an error, and a scenario that starts at once cannot use the component. One that is kept is replaced for the next scenario.
- While `trace: true` is set, a step on a page that hangs ends about 6 s after its limit.

## gRPC

- A message that a test sends on a stream as its very last step can be lost, because the stream is closed right after it. If it must arrive, wait for the reaction of the server.
- A stream proxy does not pass on the initial metadata of the backend, nor the trailers of a stream that ends with `OK`.
- A unary proxy forwards the methods of one service: `serviceName`, or the first one of the `.proto` files.
- The key `false` of a `map<bool, ...>` is sent as `true`. This comes from protobufjs and also applies to `@testurio/codec-protobuf`.
- Text metadata that is sent twice under one name arrives as one text, joined with a comma. Values of names that end with `-bin` stay separate.

## Generated Schemas

- `z.number()` refuses `NaN` and `Infinity`. A `double` or `float` of a `.proto` file with such a value fails the validation. Switch it off for the component with `validation`, or change the generated schema.
- gRPC streams: a message whose `oneof` is not set has no name in the generated files. It arrives with the name of the method.

## Message Queues

- No step checks that nothing was published, or exactly N messages. See [Nothing Was Published](/examples/message-queues#nothing-was-published) for a way that works. A message that comes twice is a [warning](/examples/message-queues#exactly-one-message), but only until the last step has ended.
- `Publisher` and `Subscriber` have no `lifetime`.
- When the connection to the broker is lost, all waits of the test case fail, also those of later steps. To restart a broker in a test, use a test case whose only `Subscriber` has `autoSubscribe: false`, and call `subscribe()` after the restart. This works with Kafka and Redis.
- Bytes that the codec cannot decode fail the test case with `ERR_DECODE`, but a wait step for this topic still waits until its limit.
- Topics, queues and exchanges that a test has created stay on the broker, except queues that are [deleted with their last consumer](/api/adapter-rabbitmq#without-an-exchange). Old messages in a queue reach the next test.

### Kafka

- Only messages without compression or with gzip can be read. With snappy, lz4 and zstd the wait fails with `ERR_CONNECTION_CLOSED`, and the text has `Snappy compression not implemented`.
- There are no patterns for topics. Name them with `waitMessageFrom([...])`.
- With a shared `groupId` each message reaches only one of the subscribers, and which one is not defined. Leave `groupId` out unless the test is about consumer groups.
- With the default settings of Apache Kafka each test case waits 3 s for its consumer group, see [Kafka Broker for Tests](/guides/kafka-test-broker).
- Apache Kafka refuses every message without a `key` in a compacted topic: `ERR_PUBLISH` with `This record has failed the validation on broker and hence be rejected`. Redpanda accepts it.
- Headers and keys arrive as texts. Bytes are read as UTF-8, and the values of a header that is there twice are joined with a comma.

### RabbitMQ

- Hooks look at the routing key of a message. One that reached the queue only through the header `CC` or `BCC` gets no hook, and the test case has the warning `WARN_UNEXPECTED_MESSAGE`. Subscribe to its routing key, or to `#`.
- All headers of a message together have to fit into one frame, 128 kB with the default settings of the broker. With more the broker closes the connection, and later messages of the `Publisher` fail too.
- An exchange that exists has to have the same type and the same `durable`. One with other settings, such as `autoDelete`, cannot be used.
- Bytes inside a list or table of `message.headers` are the JSON text of a `Buffer`. `metadata.properties.headers` has the bytes.
- A test cannot reject a message on purpose without failing. Requeue is not possible.
- `amqps://` with an IP address needs `socketOptions: { servername }`.

### Redis Pub/Sub

- Messages that are published while a connection is down are lost. Redis does not keep them.
