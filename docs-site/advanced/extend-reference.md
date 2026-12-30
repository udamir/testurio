# Reference of testurio/extend

All options of [`defineComponent()`](/advanced/extend) and all that its functions get. An editor shows the same texts at each name.

## Options of a Component

Only `kind`, `name` and `steps` are needed. Write `start` and `testCase` before `steps`.

| Option | Gets | What it is |
| --- | --- | --- |
| `kind` | | The noun in messages: `MailServer "inbox"` |
| `name` | | The name in the scenario |
| `role` | | `'resource'`, `'server'`, `'proxy'` or `'client'` (default), see [below](#role) |
| `lifetime` | | `'scenario'` (default), `'file'` or `'run'`: how long the component [is kept](/guide/kept-components) |
| `secrets` | | Names of fields whose values are never shown |
| `resources` | | Adapters or clients that other components may use too. testurio calls `dispose()` of each once, when all components have stopped |
| `start` | `context` | Opens what all test cases share. Its result is `state` |
| `stop` | `state` | Closes it. Is not called when `start` has failed |
| `resume` | `state` | The next scenario begins to use a kept component |
| `testCase.open` | `context`, also with `state` | Opens the part of a test case, at the first `own()` |
| `testCase.close` | `own, state` | Closes the part |
| `hooksReady` | `{ state, own(), operations }` | For each test case that has a hook or wait of the component, before its first step. `operations` are the names of their events: the `buy` of `event.of('buy')`, or the kind of an event without a name. Subscribe to them here |
| `testCaseFailed` | `{ testCase, state, own, warn(), attach() }` | Directly after a failure |
| `stepsEnded` | The same and `failed` | After the last step |
| `steps` | `make` | The methods of the test |
| `schema` | `{ kind, operation }` | The schema of an event, or `undefined`. It is checked before the hooks run, and `validate()` without an argument uses it |
| `expose` | `state()` | More properties of the component, for example `port` |
| `addresses` | `state` or `undefined` | `{ listen, target }`, each one `{ host, port }`: for messages, for example when a port is in use |

In `testCaseFailed` and `stepsEnded`, `own` is the part itself, or `undefined` when no step has opened it. In steps and in `hooksReady` it is a function that opens the part: `await own()`.

## Role

| | `resource` | `server` | `proxy` | `client` |
| --- | --- | --- | --- | --- |
| Starts | First | Second | Third | Last |
| An event of `start` goes to | Every test case | The one test case that takes it | The one test case that takes it | Every test case |
| An event with a name that nobody takes | Nothing | Warning | Nothing | Nothing |

The components stop the other way round, clients first. When two test cases that run at once take the same event of a server or a proxy, both fail with [`ERR_OVERLAPPING_MOCK`](/api/errors#err_overlapping_mock). The warning is [`WARN_UNEXPECTED_MESSAGE`](/api/errors#warn_unexpected_message), and it fails the test case with `failOnWarnings`.

### Which Hook Wins

Several hooks can take one event. One of them decides what `emit()` returns. Hooks of the test case come before those of `init()`, and then the order in the test counts:

- **`server`:** the first hook with an answer or a `drop()`. Only when there is none, the first one with a `transform()`.
- **Other roles:** the first hook with an answer, a `drop()` or a `transform()`.

| The hook that wins has | `emit()` returns |
| --- | --- |
| An answer | `{ kind: 'answer', answer }` |
| `drop()` | `{ kind: 'drop' }` |
| `transform()` | `{ kind: 'pass', message, isTaken: true }` with the changed message |
| No hook decides, for example only `assert()` | `{ kind: 'pass', message, isTaken: true }` with the message as it came |
| No hook takes the event | `{ kind: 'pass', message, isTaken: false }` |

## Context

`start`, `testCase.open` and the function of each step get these:

| Field | What it does |
| --- | --- |
| `emit(event, message, from)` | Gives an event to the hooks and waits. `from` is needed when the event has a [sender](/advanced/extend#several-connections). Returns `{ kind: 'answer', answer }`, `{ kind: 'drop' }` or `{ kind: 'pass', message, isTaken }`, each with `hasFailed` |
| `reject(error, { event, from })` | Ends the waits for this event, this sender, or both |
| `fail(error)` | Breaks the test case and ends its waits |
| `warn(code, text)` | Adds a warning |
| `track(promise)` | Work that the end of the test case waits for |
| `signal` | Is aborted at the end |
| `testCase` | `{ id, name }`. `undefined` in `start`, `init()` and `stop()` |

The function of a step gets also:

| Field | What it does |
| --- | --- |
| `state` | What `start` has returned |
| `own()` | Opens the part of the test case, or gives the open one |
| `from(event, name)` | The sender that a hook or wait has named with `as`. Waits until it is there |
| `value(given)` | The value, or the result when the test has given a function |
| `record({ request, response, message, payload })` | What reports show of the step |
| `attach({ name, contentType, path })` | Adds a file to the result |

## Steps

| Method | Options |
| --- | --- |
| `make.action(operation, run, options)` | `secret` |
| `make.check(operation, run, options)` | `secret` |
| `make.call(operation, run, options)` | `secret`, `schema` |
| `make.on(event, options)` | `matcher`, `label`, `from`, `as`, `methods` |
| `make.wait(event, options)` | The same and `strictOrder`: the event has to come after the step has begun |

`action` can also be called with `run` alone. `make.testCase` is the `{ id, name }` of the test case.

A wait ends after 5 s. Set another limit in your component, and the test can still change it:

```typescript
import { defineComponent, event } from 'testurio/extend';

const report = event<string>('report');

export const nightly = defineComponent({
  kind: 'Nightly',
  name: 'nightly',
  steps: (make) => ({
    waitReport: () => make.wait(report).timeout(30_000),
  }),
});
```

## Other Functions

| | |
| --- | --- |
| `event<Message, Answer, Sender>(kind, { secret })` | An event. `Answer` and `Sender` can be left out |
| `event.of(name, is)` | The event under one name. `is(from, name)` recognises it when the name is not in the message |
| `withSteps(component, more)` | [More steps](/advanced/extend#more-steps-on-a-component) on a component |
| `moduleError(code, text, { fix, cause })` | An error with a code of your component |
| `timeLimit(ms)` | For the time limit of a library: `ms`, or `undefined` while a debugger is attached |
| `isSecretField(object, name)` | Whether the value of this field is hidden |
