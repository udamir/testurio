# Assertions with `expect()`

`expect()` checks a value inside of `.assert()` and tells the expected and the received value when it fails. It is part of `testurio` and works with every test runner.

<!-- snippet
import { Client, ExpectAssertionError, HttpProtocol, expect, testCase } from 'testurio';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string; tags: string[] } };
  };
}
const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});
-->

```typescript
import { expect } from 'testurio';

const tc = testCase('get a user', (test) => {
  const api = test.use(client);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert('is Alice', (res) => {
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ id: 1, name: 'Alice' });
  });
});
```

## When `assert()` Fails

- The function throws an error, or returns a promise that rejects.
- It returns a falsy value: `false`, `0`, `''`, `null` or `NaN`.

No return value (`undefined`) passes, so a body that has only `expect()` calls needs no `return`.

## Matcher Reference

### Equality

| Matcher                | Semantics                                                                |
| ---------------------- | ------------------------------------------------------------------------ |
| `toBe(expected)`       | `Object.is(actual, expected)`                     |
| `toEqual(expected)`    | Deep structural equality, lenient (`{ a: 1 }` equals `{ a: 1, b: undefined }`). |
| `toStrictEqual(expected)` | Deep structural equality, strict (same prototype, same key count).    |

### Truthiness

| Matcher          | Pass condition         |
| ---------------- | ---------------------- |
| `toBeTruthy()`   | `Boolean(actual)`      |
| `toBeFalsy()`    | `!actual`              |
| `toBeNull()`     | `actual === null`      |
| `toBeUndefined()`| `actual === undefined` |
| `toBeDefined()`  | `actual !== undefined` |

### Numeric

| Matcher                          | Pass condition                                            |
| -------------------------------- | --------------------------------------------------------- |
| `toBeGreaterThan(n)`             | `actual > n`                                              |
| `toBeGreaterThanOrEqual(n)`      | `actual >= n`                                             |
| `toBeLessThan(n)`                | `actual < n`                                              |
| `toBeLessThanOrEqual(n)`         | `actual <= n`                                             |
| `toBeCloseTo(n, digits = 2)`     | `Math.abs(actual - n) < 10^-digits / 2`                   |

A numeric matcher fails when the value is not a number.

### String

| Matcher                          | Pass condition                                            |
| -------------------------------- | --------------------------------------------------------- |
| `toMatch(string \| RegExp)`      | String: `actual.includes(s)`. RegExp: `r.test(actual)`.   |
| `toContain(substring)`           | `actual.includes(substring)`                              |

### Collection

| Matcher                          | Pass condition                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `toContain(element)` (array)     | `actual.some((x) => Object.is(x, element))`                                    |
| `toHaveLength(n)`                | `actual.length === n`                                                          |
| `toMatchObject(partial)`         | Every key in `partial` deep-equals (loose) the same key in actual. Extra keys in actual OK. |
| `toHaveProperty(path, value?)`   | Walk `path` (dot-string or `string[]`) on actual; if `value` provided, deep-equal.      |

### Negation

Every matcher has a `.not` variant that inverts the pass/fail decision:

```typescript
expect(404).not.toBe(500);
expect(['alice']).not.toContain('admin');
expect({ id: 1, deleted: false }).not.toMatchObject({ deleted: true });
```

A matcher that does not fit the value fails as well, with and without `.not`: `expect(null).not.toMatch('x')` does not pass.

## Messages

```
Assertion failed: is Alice
  at tests/user.test.ts:12:21

  Expected: toBe 200
  Received: 404
```

`toEqual()`, `toStrictEqual()` and `toMatchObject()` add the differences, in colours for terminals. The variable `NO_COLOR` leaves them out. To remove the colours:

```typescript
declare const message: string;
const plain = message.replace(/\x1b\[\d+m/g, '');
```

Long values and differences are cut.

## Type Narrowing

`expect()` is generic. The available matchers narrow based on the actual type:

```typescript
expect(5).toBe(5);
// @ts-expect-error toMatch() is for strings
expect(5).toMatch('x');
// @ts-expect-error toBeGreaterThan() is for numbers
expect('hi').toBeGreaterThan(1);
expect([1, 2]).toContain(1);
expect({ a: 1 }).toMatchObject({ a: 1 });
```

## Other Assertion Libraries

An error of `chai`, `node:assert` or the `expect()` of your test runner stays as it is, and the test case is `failed` as with the one of Testurio. Use them for what this `expect()` does not have: matchers inside of values (`expect.any()`), snapshots, own matchers, `.resolves` and `.rejects`. The function given to `assert()` may be `async`.

## `ExpectAssertionError`

```typescript
import { ExpectAssertionError } from 'testurio';

try {
  expect<number>(1).toBe(2);
} catch (error) {
  if (error instanceof ExpectAssertionError) {
    console.log(error.code); // "ERR_EXPECT", or "ERR_MATCHER_TYPE" for a value of a wrong type
    console.log(error.operator); // "toBe"
    console.log(error.expected, error.actual); // 2 1
    console.log(error.sourceLocation); // { file: "...", line: ..., column: ... }
    console.log(error.diff); // for toEqual(), toStrictEqual() and toMatchObject()
  }
}
```
