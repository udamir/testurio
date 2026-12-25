# Shape of gRPC Messages

Requests and answers of `GrpcUnaryProtocol` always have the message in `payload`. The form without it, which was guessed from the fields of the object, is refused with `ERR_GRPC_MESSAGE`.

<!-- snippet
import { status } from '@grpc/grpc-js';
import type { SyncClientStepBuilder, SyncServerStepBuilder } from 'testurio';
import type { GrpcUnaryProtocol } from '@testurio/protocol-grpc';

declare const api: SyncClientStepBuilder<GrpcUnaryProtocol<UserService>>;
declare const backend: SyncServerStepBuilder<GrpcUnaryProtocol<UserService>>;
interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { id: number; name: string } };
  };
}
-->

## Requests and Mock Answers

Before:

```ts fragment
api.request('GetUser', { user_id: 1 });
backend.onRequest('GetUser').mockResponse((req) => ({ id: req.user_id, name: 'Alice' }));
```

After:

```typescript
api.request('GetUser', { payload: { user_id: 1 } });
backend.onRequest('GetUser').mockResponse(({ payload }) => ({ payload: { id: payload.user_id, name: 'Alice' } }));
```

The service type has the same form:

```typescript
interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { id: number; name: string } };
  };
}
```

Messages of `GrpcStreamProtocol` have not changed: `sendMessage()` and `sendEvent()` take the message itself.

## Status of a Call

A status other than `OK` reaches the handlers of `onResponse()`. Without a handler the step still fails with the status. Check `code` first:

```typescript
api.onResponse('GetUser').assert('NOT_FOUND', (res) => res.code === status.NOT_FOUND);
```

A mock ends a call with a status in the same way:

```typescript
backend.onRequest('GetUser').mockResponse(() => ({ code: status.NOT_FOUND, details: 'no such user' }));
```

## Other Changes

| Before | After |
|--------|-------|
| A method without a mock ends with `CANCELLED` | It ends with `UNIMPLEMENTED`, and the test case has a warning |
| A proxy ends every failed call with `INTERNAL` | The client gets the status, details, metadata and trailers of the backend |
| Metadata values are texts | A value may be a list, and is a `Buffer` for names that end with `-bin` |
| The type of a stream message may come from a field `message_type`, or from the only nested object | It is the field of the first `oneof` that is set, otherwise the name of the method |
| A value of a wrong type is sent as the default of its field | The step fails with `ERR_GRPC_MESSAGE` and names the field |
| `getServiceClient()` of the protocols, `extractServices()`, `toSchemaDefinition()`, `isServiceClient()`, `isGrpcNamespace()`, `hasGrpcStatus()`, `hasPayload()` | Removed. `loadGrpcSchema()` returns the services by their full name |
