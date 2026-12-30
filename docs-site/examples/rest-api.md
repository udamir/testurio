# REST API of a Service

Does the integration with an external service still work? This example wraps the API of a mail service in own steps with [`testurio/extend`](/advanced/extend): send a mail, wait until it is delivered. The API key and the form of the answers are in one place, and tests read `send()` and `waitDelivered()`.

## The Module

```typescript
// mail-api.ts
import { defineComponent, moduleError } from 'testurio/extend';
import { z } from 'zod';

const Mail = z.object({
  id: z.string(),
  to: z.string(),
  subject: z.string(),
  status: z.enum(['queued', 'delivered']),
});
interface Draft {
  to: string;
  subject: string;
}

export function mailApi(name: string, { url, apiKey }: { url: string; apiKey: string }) {
  const ask = async (path: string, signal: AbortSignal, draft?: Draft): Promise<unknown> => {
    const answer = await fetch(url + path, {
      method: draft ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: draft && JSON.stringify(draft),
      signal,
    });
    if (answer.ok) return answer.json();
    throw moduleError('mail-api/REFUSED', `${path} answered ${answer.status}: ${await answer.text()}`, {
      fix: 'check MAIL_API_KEY.',
    });
  };

  return defineComponent({
    kind: 'MailApi',
    name,
    steps: (make) => ({
      send: (draft: Draft) =>
        make.call(draft.to, ({ signal }) => ask('/mails', signal, draft), { schema: Mail }),

      waitDelivered: (to: string) =>
        make
          .call(to, ({ signal }) => ask(`/mails?to=${encodeURIComponent(to)}`, signal), { schema: z.array(Mail) })
          .retry((mails) => mails.at(-1)?.status !== 'delivered', { timeout: 1000, interval: 50 }),
    }),
  });
}
```

- `make.call()` is a step with a result. With a `schema` testurio checks each result and changes nothing. The test gets the value of the function, with the type that the schema accepts.
- `retry()` asks again while its function returns `true`.
- `signal` ends the request when the step or the test case is over.
- `moduleError()` is an error with an own code and a hint. Never put the key into its text.

## The Test

```typescript
// mail.ts
import { TestScenario, testCase } from 'testurio';
import { mailApi } from './mail-api.ts';

const { MAIL_URL = '', MAIL_API_KEY = '' } = process.env;
const mail = mailApi('mail', { url: MAIL_URL, apiKey: MAIL_API_KEY });

const scenario = new TestScenario({ name: 'Mail service', components: [mail] });

const mailIsDelivered = testCase('A mail is delivered', (test) => {
  const api = test.use(mail);
  api.send({ to: 'ann@example.com', subject: 'Welcome' }).assert('is accepted', (sent) => sent.status === 'queued');
  api.waitDelivered('ann@example.com').assert('has the subject', (mails) => mails.at(-1)?.subject === 'Welcome');
});

const result = await scenario.run(mailIsDelivered);
console.log(result.passed);
for (const { error } of result.testCases) if (error) console.log(error);
```

Mistakes are compile errors:

```ts fragment
test.use(mail).send({ to: 'ann@example.com' }); // no subject
test.use(mail).send({ to: 'a@b.c', subject: 'Hi' }).assert((sent) => sent.state === 'queued'); // no such field
test.use(mail).waitDelivered('a@b.c').assert((mails) => mails.status === 'delivered'); // a list, not one mail
```

## When the Integration Is Broken

The key is wrong:

```text
/mails answered 401: wrong key
  Fix: check MAIL_API_KEY.
  At: test case "A mail is delivered", step 1/2 send("ann@example.com"), MailApi "mail", mail.ts:12:7
```

The service has changed its answer:

```text
Validation failed: result "ann@example.com" of MailApi "mail" does not match its schema.
  id: Invalid input: expected string, received undefined
  Received: {
  "messageId": "m1",
  "to": "ann@example.com",
  "subject": "Welcome",
  "status": "queued"
}
  At: test case "A mail is delivered", step 1/2 send("ann@example.com"), MailApi "mail", mail.ts:12:7
```

The mail is never delivered:

```text
Retry exhausted after 1000ms / 20 attempt(s) for MailApi.waitDelivered("ann@example.com").
  last result: [
  {
    "id": "m1",
    "to": "ann@example.com",
    "subject": "Welcome",
    "status": "queued"
  }
]
  At: test case "A mail is delivered", step 2/2 waitDelivered("ann@example.com"), MailApi "mail", mail.ts:13:7
```

## More Steps on a Client

When the API is described for a `Client` already, `withSteps()` adds steps to it. The other steps of the client stay:

```typescript
// mail-client.ts
import { type Address, Client, HttpProtocol } from 'testurio';
import { withSteps } from 'testurio/extend';
import { z } from 'zod';

interface Draft {
  to: string;
  subject: string;
}
interface MailService {
  send: {
    request: { method: 'POST'; path: '/mails'; headers: { authorization: string }; body: Draft };
    response: { code: 202; body: { id: string } };
  };
}
const Accepted = z.object({ code: z.literal(202), body: z.object({ id: z.string() }) });

export const mailClient = (name: string, targetAddress: Address, apiKey: string) =>
  withSteps(new Client(name, { protocol: new HttpProtocol<MailService>(), targetAddress }), (steps) => ({
    sendMail(draft: Draft) {
      steps.request('send', {
        method: 'POST',
        path: '/mails',
        headers: { authorization: `Bearer ${apiKey}` },
        body: draft,
      });
      return steps.onResponse('send').validate(Accepted);
    },
  }));
```

In a test it is `test.use(client).sendMail({ to, subject })`, and `assert()` can follow.

| | Own module | `withSteps()` on a `Client` |
| --- | --- | --- |
| Calls the service with | `fetch()` or its SDK | HTTP of testurio |
| Asking again, several requests in one step | Yes | One request for each step |
| Text of a wrong key | Your own | That of the schema: `code: Invalid input: expected 202` |

## A Service to Try It

This server stands for the mail service. It delivers a mail after 150 ms:

```typescript
// mail-service.ts
import { createServer } from 'node:http';

const mails: { id: string; to: string; subject: string; status: string }[] = [];

createServer(async (request, response) => {
  if (request.headers.authorization !== 'Bearer key-123') {
    response.writeHead(401).end('wrong key');
    return;
  }
  response.setHeader('content-type', 'application/json');
  let body = '';
  for await (const part of request) body += part;
  if (request.method === 'POST') {
    const mail = { id: `m${mails.length + 1}`, ...JSON.parse(body), status: 'queued' };
    mails.push(mail);
    setTimeout(() => {
      mail.status = 'delivered';
    }, 150);
    response.writeHead(202).end(JSON.stringify(mail));
    return;
  }
  const to = new URL(request.url ?? '/', 'http://localhost').searchParams.get('to');
  response.end(JSON.stringify(mails.filter((mail) => mail.to === to)));
}).listen(4010, () => console.log('ready'));
```

Node runs the files as they are, with `"type": "module"` in `package.json`. Start the service in one terminal:

```bash
node mail-service.ts
```

Run the test in another one. It prints `true`:

```bash
MAIL_URL=http://localhost:4010 MAIL_API_KEY=key-123 node mail.ts
```

Node needs the `.ts` in the imports. TypeScript allows it with this `tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "nodenext",
    "target": "es2023",
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true
  }
}
```
