# CLI

`@testurio/cli` generates types and schemas from OpenAPI documents and `.proto` files, and [runs tests](#run-tests).

```bash
npm install @testurio/cli --save-dev
```

## Generate

```bash
# Writes api.schema.ts and service.schema.ts next to the inputs
npx testurio generate api.yaml service.proto

# All .yaml, .yml, .json and .proto files of a folder
npx testurio generate ./api/

# One input: -o is a file. Several inputs: -o is a folder
npx testurio generate api.yaml -o ./generated/api.schema.ts
npx testurio generate api.yaml service.proto -o ./generated/
```

`.yaml`, `.yml` and `.json` files are OpenAPI documents, `.proto` files are gRPC services.

The output is overwritten. If one of several inputs fails, the others are still generated, and the command ends with exit code `1`.

## Configuration

Without inputs the command reads `testurio.config.ts`. `npx testurio init` creates one:

```typescript
import { defineConfig } from '@testurio/cli';

export default defineConfig({
  generate: {
    sources: [
      { input: './api/openapi.yaml' },
      {
        input: './proto/user-service.proto',
        output: './generated/user.schema.ts',
        options: { services: ['UserService'] },
      },
      { input: './specs/', output: './generated/' },
    ],
  },
});
```

All options are in the [reference](/api/cli#configuration).

## Using the Output

### OpenAPI

The file exports `operations`, with a schema for each request and response:

```typescript
import { Client, HttpProtocol, Server, testCase } from 'testurio';
import { operations } from './petstore.schema';

const client = new Client('api', {
  protocol: new HttpProtocol({ schema: operations }),
  targetAddress: { host: 'localhost', port: 3000 },
});

const server = new Server('mock', {
  protocol: new HttpProtocol({ schema: operations }),
  listenAddress: { host: 'localhost', port: 3000 },
});

const getPet = testCase('get a pet', (test) => {
  test.use(client).request('getPet', { method: 'GET', path: '/pets/1' });
  test.use(server).onRequest('getPet').mockResponse(() => ({ code: 200, body: { id: 1, name: 'Rex' } }));
  test.use(client).onResponse('getPet').assert((res) => res.body.name === 'Rex');
});
```

`onRequest('getPet')` needs no route: method and path come from the document. The path of a request is typed as `string`.

For types without checks at run time use the type of the service, named after the title of the document:

```typescript
import type { PetStore } from './petstore.schema';

const typesOnly = new HttpProtocol<PetStore>();
```

### gRPC

The file exports a schema for each service, and one for its streaming methods:

```typescript
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';
import { userServiceSchema, type UserService } from './service.schema';

const users = new GrpcUnaryProtocol({ protoPath: 'service.proto', schema: userServiceSchema });
const usersTypesOnly = new GrpcUnaryProtocol<UserService>({ protoPath: 'service.proto' });
```

The schemas of a streaming service are in `userServiceStreamsSchema`, with the name of the method as key:

```typescript
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';
import { userServiceStreamsSchema } from './service.schema';

const watch = new GrpcStreamProtocol({
  protoPath: 'service.proto',
  serviceName: 'UserService',
  methodName: 'Watch',
  schema: userServiceStreamsSchema.Watch,
});
```

The messages have the names of the [message types](/api/protocol-grpc#message-types): the field of the `oneof` that is set, otherwise the name of the method.

## Operation ID Fallback

An operation without `operationId` gets a name from its method and path:

| Operation | Name |
|---|---|
| `GET /v1/accounts/{account-id}` | `v1getAccountsAccountId` |
| `POST /v1/orders` | `v1postOrders` |
| `GET /users/{userId}` | `getUsersUserId` |

If two operations get the same name, the command fails with `CLI_NAME_CONFLICT`. Give one of them an `operationId`.

## Run Tests

```bash
npm install testurio @testurio/vitest vitest --save-dev
npx testurio run
```

The [Test Runner](/guide/test-runner#the-command) page shows it with an example, and the [reference](/api/cli#testurio-run-files) has all options. `generate` does not need these packages.

## Formatting

The schemas of an OpenAPI document are formatted if your project has Biome: `npm install -D @biomejs/biome`.

See [Limits](/guide/limits#generated-schemas) for what the schemas do not check.
