# @testurio/cli

Generates types and Zod schemas for [Testurio](https://github.com/udamir/testurio) from OpenAPI documents and `.proto` files.

## Installation

```bash
npm install @testurio/cli --save-dev
```

## Usage

```bash
# Writes api.schema.ts and service.schema.ts next to the inputs
npx testurio generate api.yaml service.proto

# All .yaml, .yml, .json and .proto files of a folder
npx testurio generate ./api/

# One input: -o is a file. Several inputs: -o is a folder
npx testurio generate api.yaml -o ./generated/api.schema.ts
```

| Option | Description |
|---|---|
| `-c, --config <path>` | Config file |
| `-o, --output <path>` | Output file or folder. Default: `{input}.schema.ts` |
| `--quiet` | Print errors only |
| `--verbose` | Print more |

An OpenAPI document gives `operations`:

```typescript
import { HttpProtocol } from 'testurio';
import { operations, type PetStore } from './petstore.schema';

// Types, and checks at run time
const petStore = new HttpProtocol({ schema: operations });

// Types only
const petStoreTypes = new HttpProtocol<PetStore>();
```

The schemas of an OpenAPI document are formatted if your project has Biome: `npm install -D @biomejs/biome`.

A `.proto` file gives a schema for each service:

```typescript
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';
import { userServiceSchema } from './service.schema';

const users = new GrpcUnaryProtocol({ protoPath: 'service.proto', schema: userServiceSchema });
```

## Configuration

`npx testurio init` creates `testurio.config.ts`. `npx testurio generate` without inputs reads it:

```typescript
import { defineConfig } from '@testurio/cli';

export default defineConfig({
  generate: {
    sources: [
      { input: './api/openapi.yaml' },
      { input: './proto/user.proto', options: { services: ['UserService'] } },
      { input: './specs/', output: './generated/' },
    ],
  },
});
```

See the [reference](https://udamir.github.io/testurio/api/cli) for all options, and the [guide](https://udamir.github.io/testurio/guide/cli) for examples.

## License

MIT
