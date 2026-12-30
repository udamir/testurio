# Build Your Own Component

With `testurio/extend` you add what testurio does not have: a component for another protocol, a program, or the API of a service. Your methods become steps, with checks, time limits, warnings and reports like the steps of built-in components.

Do you want to call the API of a service? Begin with the [REST API example](/examples/rest-api). A server is in the [UDP example](/examples/udp-server). All options are in the [reference](/advanced/extend-reference).

::: warning Experimental
`testurio/extend` can change in a minor release until testurio 1.0. The changelog names each change.
:::

## A First Component

A component needs a `kind` for messages, a `name`, and `steps`. This one runs a command:

```typescript
// shell.ts
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { defineComponent } from 'testurio/extend';

const execute = promisify(execFile);

export const shell = (name: string) =>
  defineComponent({
    kind: 'Shell',
    name,
    steps: (make) => ({
      run: (file: string, ...args: string[]) =>
        make.call([file, ...args].join(' '), async ({ signal }) => {
          const { stdout } = await execute(file, args, { signal });
          return stdout.trim();
        }),
    }),
  });
```

```typescript
import { TestScenario, testCase } from 'testurio';
import { shell } from './shell.ts';

const terminal = shell('terminal');
const commands = new TestScenario({ name: 'Commands', components: [terminal] });

const printsVersion = testCase('Node prints its version', (test) => {
  test.use(terminal).run('node', '--version').assert('is a version', (text) => text.startsWith('v'));
});
```

The import ends in `.ts`, so that Node runs the files as they are. The [UDP example](/examples/udp-server#the-test) has the `tsconfig.json` for it.

testurio knows that `text` is a string, because the function of the step returns one.

These examples use only Node. In your component you can use a library, such as execa for programs or chokidar for files. It is a dependency of your package.

## Kinds of Steps

| Method | The step | In the test |
| --- | --- | --- |
| `make.action()` | Does something | Nothing follows |
| `make.check()` | Does something that checks the system. When it throws, the test case is `failed` and not `broken` | Nothing follows |
| `make.call()` | Has a result | `assert()`, `retry()`, `timeout()` |
| `make.on()` | Is a hook for each event | `assert()`, `transform()`, `drop()`, … |
| `make.wait()` | Waits for one event | As a hook, and `timeout()` |

The first argument of `action`, `check` and `call` is the text after the method in messages: `run("node --version")`. With `{ schema }` as last argument, `call()` checks its result and changes nothing; the test gets the type that the schema accepts. For defaults and conversions of a schema return `Schema.parse(answer)` from the function.

The function of a step gets:

| | |
| --- | --- |
| `state` | What `start` has returned |
| `own()` | The [part of this test case](#a-part-for-each-test-case) |
| `signal` | Is aborted when the step fails or the test case ends. Give it to `fetch()` and the like |
| `emit()`, `fail()`, `reject()`, `warn()`, `track()` | See [Events](#events) and [Errors](#errors-and-warnings) |
| `value()` | The value of an argument that may also be a function |
| `record()`, `attach()` | Data and [files](#files) for reports |

## Events

An event is something that a test can wait for: a line, a message, a connection. This component starts a program and has an event for each line that it prints:

```typescript
// program.ts
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { defineComponent, event } from 'testurio/extend';

const line = event<string>('line');

export const program = (name: string, file: string, args: string[]) =>
  defineComponent({
    kind: 'Program',
    name,
    start: ({ emit, fail }) => {
      const child = spawn(file, args);
      const lines: string[] = [];
      child.on('error', fail);
      createInterface(child.stdout).on('line', (text) => {
        lines.push(text);
        emit(line, text).catch(fail);
      });
      return { child, lines };
    },
    stop: ({ child }) => {
      child.kill();
    },
    steps: (make) => ({
      write: (text: string) =>
        make.action(text, ({ state }) => {
          state.child.stdin.write(`${text}\n`);
        }),
      waitLine: (part: string) => make.wait(line, { label: part, matcher: (text) => text.includes(part) }),
      lines: () => make.call('all', ({ state }) => [...state.lines]),
    }),
  });
```

```typescript
import { TestScenario, testCase } from 'testurio';
import { program } from './program.ts';

const code = `
  console.log('ready');
  process.stdin.on('data', (text) => console.log('got ' + text));
`;
const echo = program('echo', process.execPath, ['-e', code]);
const programs = new TestScenario({ name: 'Programs', components: [echo] });

const answers = testCase('The program answers', (test) => {
  const steps = test.use(echo);
  steps.lines().retry((lines) => !lines.includes('ready'), { timeout: 5000, interval: 20 });
  steps.write('hello');
  steps.waitLine('hello').assert('is confirmed', (text) => text === 'got hello');
});
```

- Call `event()` once for the file, and not in `steps`.
- `matcher` chooses the events. `label` is only a text for messages: `waitLine("hello")`.
- Hooks and waits work from the start of the test case, before its first step. So a wait also takes an event that came before its step, and it can answer like a hook.
- `emit()` returns a promise with what the hooks have decided: an answer, a `drop()`, or the message, which a `transform()` may have changed. A test can `drop()` each event. If your component cannot stop an event, ignore it as here, or throw an own error that says so.

Events with names, such as operations or topics, come from `event.of(name)`. A hook for a name gets only the events of this name, and a hook without `of()` gets none of them. For answers, `methods` adds an own method to the chain. Both are in the [UDP example](/examples/udp-server).

### Several Connections

An event can say where it comes from: its sender, for example a connection. That is the third type of `event()` and the third argument of `emit()`. A test gives a sender a name with `as`, and other steps use the name with `from`:

```typescript
// chat-room.ts
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { defineComponent, event } from 'testurio/extend';

const joined = event<string, never, Socket>('joined');
const line = event<string, never, Socket>('line');

export const chatRoom = (name: string) =>
  defineComponent({
    kind: 'ChatRoom',
    name,
    role: 'server',
    start: async ({ emit, reject, fail }) => {
      const server = createServer((socket) => {
        emit(joined, 'a guest', socket).catch(fail);
        createInterface(socket).on('line', (text) => {
          emit(line, text, socket).catch(fail);
        });
        socket.on('error', fail);
        socket.on('close', () => reject(new Error('the guest has left'), { from: socket }));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return server;
    },
    stop: (server) => {
      server.close();
    },
    expose: (server) => ({
      get port(): number {
        const address = server().address();
        return typeof address === 'object' && address ? address.port : 0;
      },
    }),
    steps: (make) => ({
      waitJoined: (guest: string) => make.wait(joined, { as: guest }),
      waitLine: (guest: string) => make.wait(line, { from: guest }),
      say: (guest: string, text: string) =>
        make.action(guest, async ({ from }) => {
          (await from(joined, guest)).write(`${text}\n`);
        }),
    }),
  });
```

```typescript
import { connect } from 'node:net';
import { TestScenario, testCase } from 'testurio';
import { defineComponent } from 'testurio/extend';
import { chatRoom } from './chat-room.ts';

const room = chatRoom('room');
const guest = (name: string) =>
  defineComponent({
    kind: 'Guest',
    name,
    testCase: {
      open: () => connect(room.port, '127.0.0.1'),
      close: (socket) => {
        socket.destroy();
      },
    },
    steps: (make) => ({
      send: (text: string) =>
        make.action(text, async ({ own }) => {
          (await own()).write(`${text}\n`);
        }),
    }),
  });
const [laptop, phone] = [guest('laptop'), guest('phone')];
const chat = new TestScenario({ name: 'Chat', components: [room, laptop, phone] });

const twoGuests = testCase('Two guests', (test) => {
  test.use(laptop).send('hello');
  test.use(room).waitJoined('ann');
  test.use(phone).send('hi');
  test.use(room).waitJoined('bob');
  test.use(room).waitLine('bob').assert('is that of bob', (text) => text === 'hi');
  test.use(room).waitLine('ann').assert('is that of ann', (text) => text === 'hello');
});
```

The first guest that joins is `ann`, the second one `bob`. The names hold for one test case.

<!-- snippet
const chatResult = await chat.run(twoGuests);
if (!chatResult.passed || chatResult.testCases[0]?.warnings.length !== 0) throw new Error(chatResult.testCases[0]?.error);
-->

### Events Before the Test Case

**An event that you emit during `start()` is lost.** No test case runs yet, so no hook and no wait gets it. The same holds for all that comes before a test case begins. A wait for it ends with its time limit, and the message says so:

```text
Fix: connected came before this test case began, and a test case gets only what comes later. Let one of its steps cause it, or let the module offer it again in hooksReady().
```

There are two ways:

1. **Keep a list** in `state`, and read it with `call()` and `retry()`, as `lines()` does above. This is right for logs.
2. **Offer it again** in `hooksReady`. It is called for each test case, when its hooks are known and no step has run. This is right for what is still there, for example an open connection:

```typescript
// tills.ts
import { defineComponent, event } from 'testurio/extend';

const connected = event<string>('connected');

export const tills = (name: string) =>
  defineComponent({
    kind: 'Tills',
    name,
    start: ({ emit, fail }) => {
      const open = ['till 1'];
      emit(connected, 'till 1').catch(fail); // lost, there is no test case yet
      return open;
    },
    testCase: { open: (context) => context },
    hooksReady: async ({ state, own }) => {
      const { emit, fail } = await own();
      for (const till of state) emit(connected, till).catch(fail); // offered again
    },
    steps: (make) => ({
      waitConnected: () => make.wait(connected),
    }),
  });
```

Use the `emit` of `testCase.open` for this, as here. Its events are for this test case only. Those of `start` go to all test cases that run.

<!-- snippet
import { TestScenario, testCase } from 'testurio';
import { tills } from './tills.ts';

const shop = tills('shop');
const tillScenario = new TestScenario({ name: 'Tills', components: [shop] });
const first = testCase('first', (test) => {
  test.use(shop).waitConnected().assert((till) => till === 'till 1');
});
const second = testCase('second', (test) => {
  test.use(shop).waitConnected().assert((till) => till === 'till 1');
});
const tillResult = await tillScenario.run(first, second);
if (tillResult.testCases.length !== 2) throw new Error('both test cases have to run');
-->

## A Part for Each Test Case

What a test case needs for itself, such as a connection or a folder, belongs in `testCase`. `open` is called when a step uses `own()` for the first time, and `close` at the end of the test case:

```typescript
// folder.ts
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineComponent, moduleError } from 'testurio/extend';

export const folder = (name: string) =>
  defineComponent({
    kind: 'Folder',
    name,
    testCase: {
      open: () => mkdtemp(path.join(tmpdir(), 'test-')),
      close: (directory) => rm(directory, { recursive: true, force: true }),
    },
    steps: (make) => ({
      write: (file: string, text: string) =>
        make.action(file, async ({ own }) => writeFile(path.join(await own(), file), text)),
      read: (file: string) =>
        make.call(file, async ({ own }) =>
          readFile(path.join(await own(), file), 'utf8').catch((cause: unknown) => {
            throw moduleError('folder/NO_FILE', `there is no file ${file}`, { fix: 'write it first.', cause });
          })
        ),
    }),
  });
```

A step that only waits does not open the part. When the other side speaks first, for example a mail server with its greeting, open the part in `hooksReady`: `hooksReady: async ({ own }) => { await own(); }`. It is called for each test case that has a hook or wait of the component.

`close` is called once for each part, also after a failure, and when a step has closed something of it before. So it must be able to find nothing left, as `force: true` does here.

<!-- snippet
import { TestScenario, testCase } from 'testurio';
import { folder } from './folder.ts';

const files = folder('files');
const folderScenario = new TestScenario({ name: 'Folder', components: [files] });
const keepsText = testCase('keeps a text', (test) => {
  test.use(files).write('a.txt', 'one');
  test.use(files).read('a.txt').assert((text) => text === 'one');
});
const folderResult = await folderScenario.run(keepsText);
if (!folderResult.passed) throw new Error(folderResult.testCases[0]?.error);
-->

## Errors and Warnings

- Throw an error in a step. `moduleError(code, text, { fix })` gives it a code of your component, `'folder/NO_FILE'`, which tests read as `error.code`.
- `fail(error)` is for errors that come at another time, from streams, timers and events. It breaks the test case and ends its waits. When everything is over, it is enough alone.
  When your own `close` ends a connection, its event comes too. That is no error, and `signal` tells it: `socket.on('close', () => { if (!signal.aborted) fail(new Error('connection lost')); })`.
- `reject(error, { event })` or `{ from }` ends only the waits for one event or one [sender](#several-connections). The test case goes on.
- `track(promise)` is for work that a step starts and no step waits for. The test case waits for it at its end, up to a second. For a loop that reads until the end write `read().catch(fail)`.
- `warn(code, text)` adds a warning. It fails the test only with `failOnWarnings`.

## Secrets

Values of fields such as `password` and `token` are hidden in errors, records and reports. Name more of them with `secrets: ['pin']` in the component. They hold for all components.

`{ secret: true }` as last argument of a step, or in `event()`, hides a whole value.

Both do not hide the name of a step, or a text that your component writes. Never put a secret there.

## Files

`attach({ name, contentType, path })` adds a file to the result. Vitest and Allure show it. The `path` is absolute, and the file has to stay until the end of the run. So do not attach a file that `close` removes.

A step has `attach`, and so do `testCaseFailed` and `stepsEnded`. `testCaseFailed` runs directly after a failure, which is the time for a log or a picture.

## The Order of the Calls

What each function gets is in the [reference](/advanced/extend-reference#options-of-a-component). Only `steps` is needed. testurio calls the others at these times:

| When | Function | For |
| --- | --- | --- |
| The scenario starts | `start` | Connections and servers for all test cases. Its result is `state` |
| A test case starts | `hooksReady` | Subscribe, or offer events again |
| The first `own()` | `testCase.open` | The part of this test case |
| Directly after a failure | `testCaseFailed` | A picture or a log |
| All steps have ended | `stepsEnded` | Warn about what is left, for example a mail that nobody has read |
| The test case ends | `testCase.close` | Close the part |
| The scenario ends | `stop` | Close what `start` has opened |
| A [kept component](/guide/kept-components) gets the next scenario | `resume` | Clean up from the last one |

`testCaseFailed` and `stepsEnded` of all components together have half of `stopTimeout`, 2.5 s by default. What takes longer is a warning, and its file is missing.

When does what still work?

| | In steps | In `testCaseFailed`, `stepsEnded` | In `close` | Later |
| --- | --- | --- | --- | --- |
| `own` | `own()` opens the part | The part, or `undefined` when no step has opened it | Error `ERR_TEST_CASE_ENDED` | The same error |
| `fail()` | Breaks the test case | Breaks it | Breaks it | Warning of the run |
| `warn()` | Warning of the test case | The same | The same | Warning of the run |
| `attach()` | File at the result | File at the result | From a step that still works: file at the result | Warning of the run |
| `signal` | Open | Open | Aborted | Aborted |

## Rules

1. Write `start` and `testCase` before `steps`. TypeScript finds the types in this order.
2. In `start`, do what can fail before you open a port. When `start` throws, nobody calls `stop`.
3. Methods of `steps` make their steps at once, and return what `make` gives, a plain object, or nothing. Only `steps` itself may return an object of a class.
4. `expose` adds properties to the component, such as a `port`. They cannot be called `name` or `kind`. Its `state()` throws before the start and after the stop.
5. If others may add steps to a chain of yours, describe the chain as an interface with methods that return `this`.

## More Steps on a Component

`withSteps()` adds steps to any component, a built-in one too. The steps that it has stay:

```typescript
// logged-in.ts
import { withSteps } from 'testurio/extend';
import { program } from './program.ts';

export const greeter = (name: string, file: string, args: string[]) =>
  withSteps(program(name, file, args), (steps) => ({
    greet(person: string) {
      steps.write(person);
      return steps.waitLine(person);
    },
  }));
```

The result is the same component with more steps, and not a second one. So list only one of the two in `components`: both are the error `The same component is listed twice`. `test.use()` takes either.

A function can also add steps to every component that has the ones it needs:

```typescript
// with-greeting.ts
import { type Component, withSteps } from 'testurio/extend';

interface CanWrite {
  write: (text: string) => void;
  greet?: never;
}

export const withGreeting = <C extends Component<CanWrite>>(component: C) =>
  withSteps(component, (steps) => ({
    greet(person: string) {
      steps.write(`Hello ${person}`);
    },
  }));
```

- Write the steps that it needs as properties, `write: (text: string) => void`, and not as methods. Then a component whose step needs something else is a compile error.
- `greet?: never` makes it a compile error to add `greet` twice.
- With this line another function for every component cannot call `withGreeting()` itself: the type of `greet` is then `never`. Ask for the step instead, `C extends Component<{ greet: (person: string) => void }>`, and call one after the other: `withParty(withGreeting(echo))`.

<!-- snippet
import { TestScenario, testCase } from 'testurio';
import { type Component, withSteps } from 'testurio/extend';
import { withGreeting } from './with-greeting.ts';
import { program } from './program.ts';

const withParty = <C extends Component<{ greet: (person: string) => void }>>(component: C) =>
  withSteps(component, (steps) => ({
    greetAll(...people: string[]) {
      for (const person of people) steps.greet(person);
    },
  }));
const guests = withParty(withGreeting(program('guests', process.execPath, ['-e', 'process.stdin.resume()'])));
const partyScenario = new TestScenario({ name: 'Party', components: [guests] });
const party = testCase('greets all', (test) => {
  test.use(guests).greetAll('Ann', 'Bob');
});
const partyResult = await partyScenario.run(party);
if (!partyResult.passed) throw new Error(partyResult.testCases[0]?.error);
-->

## Publish a Component

Name testurio as a peer dependency, so that the project has one copy:

```json
{ "peerDependencies": { "testurio": ">=0.11 <2" } }
```

- With an own copy of testurio in your package, components of `defineComponent()` still run. testurio refuses one that it cannot run with [`ERR_MODULE_CONTRACT`](/api/errors#err_module_contract).
- A built-in component, such as a `Client`, has to come from the version that runs the test, else it is [`ERR_OTHER_COPY`](/api/errors#err_other_copy). So take it as an argument, and do not create it in your package.

Test your component as its users do, with a scenario: a step that succeeds, one that fails with the text of its error, a time limit, and two test cases at once.
