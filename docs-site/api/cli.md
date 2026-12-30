# @testurio/cli

```bash
npm install @testurio/cli --save-dev
```

See the [CLI guide](/guide/cli) for examples.

## Commands

### `testurio generate [inputs...]`

| Option | Description |
|---|---|
| `-c, --config <path>` | Config file |
| `-o, --output <path>` | Output file for one input, folder for several. Default: `{input}.schema.ts` next to the input |
| `--quiet` | Print errors only |
| `--verbose` | Print more |

With inputs no config file is read.

### `testurio run [files...]`

Runs test files with Vitest, see [Test Runner](/guide/test-runner#the-command). It needs `@testurio/vitest` and `vitest`. `files` are parts of file names. `tests/users.test.ts:12`, with the whole path, is the test at this line.

| Option | Description |
|---|---|
| `-t, --test-name-pattern <pattern>` | Only tests whose full name matches: `"Users > Get user"` |
| `--parallel`, `--no-parallel` | Run test files at the same time, or one after another (default) |
| `--max-workers <n>` | At most so many files at the same time: `4` or `50%`. Needs `--parallel` |
| `--timeout <ms>` | Limit for one test case, `0`: none |
| `--retry <n>` | Repeat a failed test case up to n times |
| `--bail <n>` | Stop after n failed tests |
| `--shard <i/n>` | Run one part of the files |
| `--watch` | Run again when a file changes. On macOS it can [stand still](/guide/limits#vitest) |
| `--coverage` | Collect coverage |
| `--reporter <name>` | One more reporter of Vitest: `junit`, `json`, `html`, `blob`. Can be repeated. `default`, `dot` and others that print replace the output |
| `--output-file <path>` | File for one `--reporter` of `junit`, `json` or `blob`. For several: `-- --outputFile.junit=<path>` |
| `--fail-on-warnings` | Warnings fail their test |
| `--pass-with-no-tests` | A run without a test file, or with a filter for which no test runs, is no error |
| `--verbose` | Print the steps of all tests and what they have sent and received |
| `--view <view>` | [Live view](/guide/test-runner#live-view) of the running tests: `auto` (default), `live` or `plain`. Not beside a `--reporter` that prints |
| `--env-file <path>` | Read environment variables. Can be repeated: the last file wins, but not over variables that are set |
| `-c, --config <path>` | Config file |
| `-- <options>` | All other options of Vitest. Some of them, such as `--typecheck.only`, have no effect here |

| Exit code | Result |
|---|---|
| `0` | All tests have passed or are skipped |
| `1` | A test, a start, a `stop` or the stop of a component failed or did not end, an error outside of tests, a wrong option, no test file, no test that runs for `-t` or `-- --tagsFilter`, `.only` in CI |
| `130`, `143` | Ctrl+C, SIGTERM |

With `--shard` a filter for which no test runs is no error, because the test may be in another shard.

### `testurio init`

Creates `testurio.config.ts`.

## Configuration

The first of `testurio.config.ts`, `.js`, `.mjs`, `.cjs`, `.json`, `.yaml` and `.yml` in the current folder is used. Paths are relative to it.

`testurio.config.ts` needs no `typescript` package: Node.js runs it and only removes the types. Import types with `import type`, and write the extension in imports of files. A config with an enum or a namespace needs TypeScript 5 or 6 in the project.

```typescript
import { defineConfig } from '@testurio/cli';

export default defineConfig({
  generate: {
    sources: [
      { input: './api/openapi.yaml', options: { zod: { strict: { response: true } } } },
      { input: ['./proto/user.proto', './proto/order.proto'], options: { includeDirs: ['./proto/shared'] } },
    ],
  },
});
```

| Field | Description |
|---|---|
| `input` | File or folder. For gRPC also a list of files |
| `output` | File, or folder if `input` is one. Default: `{input}.schema.ts` |
| `options` | See below |

Unknown fields and options are refused with `CLI_CONFIG`.

### OpenAPI Options

| Option | Default | Description |
|---|---|---|
| `zod.strict.response`, `zod.strict.body` | `false` | Refuse fields that the document does not name |
| `zod.coerce.query`, `zod.coerce.params` | `false` | Write `z.coerce` into the schemas. Tests do not need it: a handler of a server gets a number where the document says number, with and without it. A boolean is one only without it. With it a request may have any value of a query |
| `operationsMap` | `true` | `false` leaves out `operations` and the types, so that only the single schemas remain |

A field is optional in the schema when the document does not list it in `required`. Its `default` becomes `.default()`. A required field has none, because it must always be sent.

### gRPC Options

| Option | Default | Description |
|---|---|---|
| `services` | all | Names of the services |
| `streaming` | `true` | `false` leaves out streaming methods |
| `includeDirs` | — | Further folders for imports |
| `metadata.optionName` | `"required_headers"` | Method option that lists the required metadata |

### Options of `run`

```typescript
import { defineConfig } from '@testurio/cli';
import { AllureReporter } from '@testurio/reporter-allure';

export default defineConfig({
  run: {
    include: ['tests/e2e/**/*.test.ts'],
    timeout: 30_000,
    failOnWarnings: true,
    reporters: [new AllureReporter({ includePayloads: true })],
  },
});
```

| Option | Default | Description |
|---|---|---|
| `include`, `exclude` | As in `vitest.config.ts` | Test files, from the current folder. Not for a `vitest.config.ts` with `projects` |
| `parallel` | `false` | Run test files at the same time |
| `maxWorkers` | As in Vitest | At most so many files at the same time: `4` or `"50%"`. Needs `parallel: true` |
| `timeout` | None | Limit for one test case in ms, `0`: none |
| `failOnWarnings` | `false` | Warnings fail their test |
| `verbose` | `false` | Print the steps of all tests and what they have sent and received |
| `view` | `'auto'` | [Live view](/guide/test-runner#live-view) of the running tests: `'auto'`, `'live'` or `'plain'` |
| `reporters` | `[]` | [Reporters of testurio](/guide/reporting), in a config in TypeScript or JavaScript. Not one that [`TesturioReporter`](/guide/test-runner#reports) in `vitest.config.ts` has too |

Only `testurio run` reads them, not `vitest` and not an editor. Options of Vitest, such as `retry` or `projects`, belong into `vitest.config.ts`.

The first one that is set counts:

| Setting | Order |
|---|---|
| Time limit | `--timeout`, `timeout` of the scenario, `run.timeout` |
| Parallel files | `--parallel`, `--no-parallel`, `run.parallel`, `fileParallelism` in `vitest.config.ts`. `maxWorkers` there does not switch them on |
| Live view | `--view`, `run.view`, `view` of a `TesturioReporter` in `vitest.config.ts` |
| Others | Flag, `testurio.config.ts`, `vitest.config.ts`. `failOnWarnings` and `verbose` are on when one place switches them on |

## Errors

An error is printed as `error [CODE]: text`, and the exit code is `1`:

```
error [CLI_INVALID_SPEC]: Invalid OpenAPI spec.
  Input: api.yaml

  Found 2 error(s):
  1. /info: must have required property 'version'
  2. /paths/~1pets/get/responses/200: must have required property 'description'

  Fix these and re-run.
```

| Code | Meaning |
|---|---|
| `CLI_CONFIG` | The config file is missing or wrong |
| `CLI_INPUT` | An input does not exist or has another type |
| `CLI_PARSE` | An input is no valid YAML, JSON or Protocol Buffers. The text has file, line and column |
| `CLI_INVALID_SPEC` | An OpenAPI document has errors. All of them are listed |
| `CLI_NAME_CONFLICT` | Two operations or types get the same name |
| `CLI_OUTPUT` | The output cannot be written |
| `CLI_RUN` | `testurio run` cannot start the tests, or a filter matches no test |

## Use in Code

| Export | Description |
|---|---|
| `defineConfig(config)` | Types for the config file. That of the section `run` is `RunConfig` |
| `createCli()` | The command, a `Command` of `commander` |
| `loadConfig(path?)` | Reads and checks a config file: `{ config, filepath }` |
| `configSchema` | Zod schema of the config |
| `resolveInputs(inputs)`, `expandDirectorySources(config, folder)` | Replace folders by their files |
| `buildSourcesFromInputs(inputs, output?)`, `resolveOutputPath(input)` | Sources and output paths as the command makes them |
