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
| `zod.coerce.query`, `zod.coerce.params` | `false` | Write `z.coerce` into the schemas. Tests do not need it: a number in a query is accepted anyway, and a handler gets the text |
| `operationsMap` | `true` | `false` leaves out `operations` and the types, so that only the single schemas remain |

### gRPC Options

| Option | Default | Description |
|---|---|---|
| `services` | all | Names of the services |
| `streaming` | `true` | `false` leaves out streaming methods |
| `includeDirs` | — | Further folders for imports |
| `metadata.optionName` | `"required_headers"` | Method option that lists the required metadata |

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

## Use in Code

| Export | Description |
|---|---|
| `defineConfig(config)` | Types for the config file |
| `createCli()` | The command, a `Command` of `commander` |
| `loadConfig(path?)` | Reads and checks a config file: `{ config, filepath }` |
| `configSchema` | Zod schema of the config |
| `resolveInputs(inputs)`, `expandDirectorySources(config, folder)` | Replace folders by their files |
| `buildSourcesFromInputs(inputs, output?)`, `resolveOutputPath(input)` | Sources and output paths as the command makes them |
