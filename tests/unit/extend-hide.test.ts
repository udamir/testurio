/** Copies without secrets of what a module of testurio/extend has thrown (D-22) */

import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { bareError, copyOfError, withoutSecrets } from "../../packages/core/src/extend/hide";
import { withoutNames } from "../../packages/core/src/extend/secret";
import { ShownErrors } from "../../packages/core/src/extend/shown-errors";

const VALUE = "hunter2";

/** With what no report shows by default */
const shownOf = (value: unknown) => inspect(value, { depth: 20, showHidden: true, getters: true });

describe("T-21: withoutSecrets()", () => {
	it.each<[string, unknown, unknown]>([
		["a text", `password=${VALUE}`, "password=***"],
		["a number", 5, 5],
		["nothing", null, null],
		["a Map", new Map([["password", VALUE]]), new Map([["password", "***"]])],
		["a Set", new Set([{ password: VALUE }]), new Set([{ password: "***" }])],
		[
			"a list with holes",
			Object.assign(new Array(3), { 1: { password: VALUE } }),
			[undefined, { password: "***" }, undefined],
		],
		["search parameters", { query: new URLSearchParams({ password: VALUE }) }, { query: expect.anything() }],
		["bytes", { body: Buffer.from(`password=${VALUE}`) }, { body: Buffer.from("password=*******") }],
		["an ArrayBuffer", { body: new TextEncoder().encode(`password=${VALUE}`).buffer }, { body: expect.anything() }],
		[
			"a DataView",
			{ body: new DataView(new TextEncoder().encode(`password=${VALUE}`).buffer) },
			{ body: expect.anything() },
		],
		["a value that is hidden already", { password: "***" }, { password: "***" }],
	])("T-21: %s", (_, value, expected) => {
		const result = withoutSecrets(value);

		expect(result).toEqual(expected);
		expect(shownOf(result)).not.toContain(VALUE);
	});

	it("T-21: gives the same object when there is nothing to hide", () => {
		const url = new URL("http://localhost/a");
		const clean = { url, at: new Date(0), list: [1, { a: new Map([[url, new Set([1])]]) }], body: Buffer.from("x") };

		expect(withoutSecrets(clean)).toBe(clean);
	});

	it("T-21: a symbol and a class that prints itself are searched too", () => {
		const url = new URL(`http://ann:${VALUE}@localhost/a`);
		const value = { url, [Symbol("inner")]: { password: VALUE }, name: "Ann" };

		const result = withoutSecrets(value);

		expect(result).toMatchObject({ name: "Ann" });
		expect(shownOf(result)).not.toContain(VALUE);
		expect(JSON.stringify(result)).toContain("http://ann:***@localhost/a");
	});

	it("T-21: a secret under a symbol, or only in what a class prints of itself, is a secret too", () => {
		class Card {
			readonly #pin = VALUE;
			[inspect.custom]() {
				return `Card { password: "${this.#pin}" }`;
			}
		}

		for (const value of [
			{ [Symbol("inner")]: { password: VALUE }, name: "Ann" },
			{ card: new Card(), name: "Ann" },
		]) {
			const result = withoutSecrets(value);

			expect(result).toMatchObject({ name: "Ann" });
			expect(shownOf(result)).not.toContain(VALUE);
		}
	});

	it("T-21: two places with one object have one copy", () => {
		const user = { password: VALUE };

		const result = withoutSecrets([user, user]);

		expect(result).toEqual([{ password: "***" }, { password: "***" }]);
		expect(Reflect.get(Object(result), 0)).toBe(Reflect.get(Object(result), 1));
	});

	it("T-21: a toJSON() that throws tells nothing, and does not throw in the copy", () => {
		const value = {
			name: "Ann",
			toJSON() {
				throw new Error(VALUE);
			},
		};

		const result = withoutSecrets(Object.assign(new Error("refused"), { value: { ...value, password: VALUE } }));

		expect(() => JSON.stringify(result)).not.toThrow();
		expect(result).toBeInstanceOf(Error);
	});

	it("T-21: an object that cannot be read becomes an error that says so", () => {
		const { proxy, revoke } = Proxy.revocable({}, {});
		revoke();

		expect(withoutSecrets(proxy)).toMatchObject({ message: expect.stringContaining("cannot be shown") });
	});
});

describe("T-21: an error of which a part cannot be read", () => {
	const refuse = () => {
		throw new Error(VALUE);
	};

	it("T-21: with a toJSON() that throws it keeps its text and fields", () => {
		const error = Object.assign(new Error("refused"), { status: 401, password: VALUE, toJSON: refuse });

		const result = withoutSecrets(error);

		expect(result).toMatchObject({ message: "refused", status: 401, password: "***" });
		expect(JSON.stringify(result)).toBeUndefined();
	});

	it("T-21: with a hidden getter that throws, the copy gives nothing there", () => {
		const error = Object.assign(new Error("refused"), { password: VALUE });
		Object.defineProperty(error, "late", { get: refuse, enumerable: false });

		expect(Reflect.get(Object(withoutSecrets(error)), "late")).toBeUndefined();
	});

	it("T-21: nested too deeply it keeps its text", () => {
		let list: object = { password: VALUE };
		for (let depth = 0; depth < 50_000; depth++) list = { list };

		const result = withoutSecrets(Object.assign(new RangeError("refused"), { list }));

		expect(result).toBeInstanceOf(RangeError);
		expect(result).toMatchObject({ message: "refused" });
		expect(Object.keys(Object(result))).toEqual([]);
	});
});

describe("T-21: what only the class of an object knows (V1 to V4 of verify-phase-2.md)", () => {
	class Refused extends Error {
		readonly #pin = VALUE;
		get request() {
			return { password: this.#pin };
		}
	}
	class Named extends Error {
		readonly #pin = VALUE;
		get password() {
			return this.#pin;
		}
	}
	class Deep extends Error {
		readonly #pin = VALUE;
		get [Symbol("password")]() {
			return this.#pin;
		}
	}
	class Late extends Error {
		get answer(): string {
			throw new Error("not there yet");
		}
	}
	const user = {
		name: "Ann",
		get password() {
			return VALUE;
		},
	};
	const hidden = Object.defineProperty(new Error("no"), "password", { get: () => VALUE, configurable: true });

	it.each<[string, Error]>([
		["a getter of the class, below it", new Refused("no")],
		["a getter of the class with such a name", new Named("no")],
		["a getter of the class under a symbol", new Deep("no")],
		["an own getter that is not enumerable", hidden],
		["an own getter of an object in it", Object.assign(new Error("no"), { user })],
		["a getter of the class of its cause", new Error("no", { cause: new Refused("no") })],
	])("T-21: %s is searched too (V1)", (_, error) => {
		const result = withoutSecrets(error);

		expect(result).not.toBe(error);
		expect(result).toBeInstanceOf(error.constructor);
		expect(result).toMatchObject({ message: "no" });
		expect(shownOf(result)).not.toContain(VALUE);
		for (let at: unknown = result; at instanceof Error; at = at.cause)
			for (const name of ["request", "password", "user"])
				expect(JSON.stringify(Reflect.get(at, name)) ?? "").not.toContain(VALUE);
	});

	it("T-21: a getter that throws gives nobody anything, so the error stays the same (V1)", () => {
		const error = new Late("no");

		expect(withoutSecrets(error)).toBe(error);
	});

	it("T-21: a symbol with the name of a secret is one (V2)", () => {
		const error = Object.assign(new Error("no"), { [Symbol("password")]: VALUE, status: 401 });

		const result = withoutSecrets(error);

		expect(result).toMatchObject({ message: "no", status: 401 });
		expect(shownOf(result)).not.toContain(VALUE);
	});

	it("T-21: a long chain of objects with toJSON() costs no more than one without (V3)", () => {
		class Link {
			constructor(readonly next?: Link) {}
			toJSON(): object {
				return { ...this };
			}
		}
		let chain = new Link();
		for (let count = 0; count < 4000; count++) chain = new Link(chain);
		const error = Object.assign(new Error("no"), { chain });
		const begun = performance.now();

		expect(withoutSecrets(error)).toBe(error);
		// 7 s before, now about 20 ms
		expect(performance.now() - begun).toBeLessThan(1500);
	});

	it("T-21: what toJSON() gives is hidden below it too, and each object in it is asked itself (V3)", () => {
		const inner = { name: "Ann", toJSON: () => ({ name: "Ann", password: VALUE }) };
		const error = Object.assign(new Error("no"), { data: { toJSON: () => ({ list: [inner] }) } });

		const result = withoutSecrets(error);

		expect(JSON.parse(JSON.stringify(result))).toEqual({ data: { list: [{ name: "Ann", password: "***" }] } });
	});

	const cyclic: Record<string, unknown> = {};
	cyclic.self = cyclic;
	it.each<[string, () => unknown]>([
		["throws", () => Reflect.get(new Late("no"), "answer")],
		["is cyclic", () => cyclic],
		["gives a BigInt", () => ({ id: 1n })],
	])("T-21: a toJSON() that %s is no secret, so the error stays the same (V4)", (_, toJSON) => {
		const error = Object.assign(new Error("no"), { data: { toJSON } });

		expect(withoutSecrets(error)).toBe(error);
	});
});

describe("T-21: getters and toJSON() that make objects without an end (P1 of verify-phase-3.md)", () => {
	class Node {
		readonly #pin = VALUE;
		get next(): Node {
			return new Node();
		}
		get request() {
			return { password: this.#pin };
		}
	}
	const row = (): object => ({
		get next() {
			return row();
		},
	});
	const spread = {
		id: 1,
		toJSON() {
			return { ...this };
		},
	};
	class Money {
		readonly amount = 1;
		toJSON(): Money {
			return new Money();
		}
	}
	const report = (count: number) => ({
		get rows() {
			return Array.from({ length: count }, (_, id) => ({ id }));
		},
	});

	it.each<[string, () => unknown, unknown]>([
		["a getter of a class", () => new Node(), {}],
		["an own getter", row, {}],
		["toJSON() that spreads", () => spread, { id: 1 }],
		["toJSON() of a class", () => new Money(), { amount: 1 }],
		["a large answer of a getter", () => [report(20_000)], [{}]],
	])("T-21: with %s the error keeps its fields, and a report comes to an end", (_, make, shown) => {
		const list = Array.from({ length: 100 }, () => report(200));
		const error = Object.assign(new Error("no"), { status: 401, endless: make(), list });

		const result = withoutSecrets(error);

		expect(result).toBeInstanceOf(Error);
		expect(result).toMatchObject({ message: "no", status: 401 });
		expect(shownOf(result)).not.toContain(VALUE);
		expect(JSON.parse(JSON.stringify(result))).toEqual({ status: 401, endless: shown, list: expect.any(Array) });
	});

	it("T-21: such a getter gives nothing in the copy, and a getter beside it what it gave, without secrets", () => {
		const result = withoutSecrets(Object.assign(new Error("no"), { node: new Node() }));

		expect(result).toHaveProperty("node.next", undefined);
		expect(result).toHaveProperty("node.request.password", "***");
	});

	it("T-21: such a toJSON() is left out, because a copy that is 10 000 levels deep ends the stack", () => {
		const result = withoutSecrets(Object.assign(new Error("no"), { spread, plain: { toJSON: () => "text" } }));

		expect(result).toHaveProperty("spread.toJSON", undefined);
		expect(result).toHaveProperty("plain.toJSON", expect.any(Function));
	});

	it("T-21: a secret that comes after what is endless is hidden all the same", () => {
		class Late extends Error {
			readonly #pin = VALUE;
			readonly node = new Node();
			get last() {
				return { password: this.#pin };
			}
		}

		const result = withoutSecrets(new Late("no", { cause: { password: VALUE } }));

		expect(result).toBeInstanceOf(Late);
		expect(shownOf(result)).not.toContain(VALUE);
		expect(result).toHaveProperty("cause.password", "***");
		expect(JSON.stringify(Reflect.get(Object(result), "last")) ?? "").not.toContain(VALUE);
	});

	it("T-21: a getter that begins work which fails leaves no rejection that nobody handles", async () => {
		const seen: unknown[] = [];
		const listen = (reason: unknown) => seen.push(reason);
		process.on("unhandledRejection", listen);
		class Client {
			get ready() {
				return Promise.reject(new Error("not connected"));
			}
			toJSON() {
				return Promise.reject(new Error("not connected"));
			}
		}
		const own = {
			get ready() {
				return Promise.reject(new Error("not connected"));
			},
		};
		const error = Object.assign(new Error("no"), { client: new Client(), own });

		expect(withoutSecrets(error)).toBe(error);
		await new Promise((resolve) => setTimeout(resolve, 10));
		process.off("unhandledRejection", listen);

		expect(seen).toEqual([]);
	});
});

describe("T-21: what is too large to be searched", () => {
	const many = () => Array.from({ length: 100_001 }, (_, id) => ({ id }));

	it("T-21: an error keeps its class, text and code, and whether it is a failed check", () => {
		class Refused extends RangeError {}
		const error = Object.assign(new Refused("no"), {
			code: "E1",
			rows: many(),
			password: VALUE,
			matcherResult: { pass: false },
		});

		const result = withoutSecrets(error);

		expect(result).toBeInstanceOf(Refused);
		expect(result).toMatchObject({ message: "no", code: "E1", matcherResult: {}, stack: error.stack });
		expect(Object.keys(Object(result))).not.toContain("rows");
		expect(shownOf(result)).not.toContain(VALUE);
	});

	it("T-21: another object becomes an error, and a second copy works too", () => {
		expect(withoutSecrets(many())).toBeInstanceOf(Error);
		expect(copyOfError(Object.assign(new Error("no"), { rows: many() }), "again").message).toBe("again");
	});
});

it("T-21: bareError() keeps a code that is a text, and no object under this name", () => {
	const codeOf = (code: unknown) => Reflect.get(bareError(Object.assign(new Error("no"), { code })), "code");

	expect(codeOf("E1")).toBe("E1");
	expect(codeOf({ answer: VALUE })).toBeUndefined();
});

describe("T-21: copyOfError()", () => {
	it("T-21: gives another object with the content of the first, also of a class with private fields", () => {
		class Full extends Error {
			readonly #room = 7;
			get room() {
				return this.#room;
			}
			override toString() {
				return `room ${this.#room}`;
			}
		}
		const cause = { a: 1 };
		const error = new Full("no", { cause });

		const copy = copyOfError(error, "with a place");

		expect(copy).not.toBe(error);
		expect(copy).toBeInstanceOf(Full);
		expect(copy.cause).toBe(cause);
		expect(copy.stack).toContain("with a place");
		expect(Reflect.get(copy, "room")).toBe(7);
		expect(String(copy)).toBe("Error: with a place");
	});
});

describe("T-21: what a test case gets of an error", () => {
	it("T-21: the same copy each time", () => {
		const errors = new ShownErrors();
		const error = Object.assign(new Error("no"), { password: VALUE });

		const first = errors.of(error);

		expect(first).not.toBe(error);
		expect(errors.of(error)).toBe(first);
		expect(errors.of(first)).toBe(first);
	});

	it("T-21: of two secrets that a check has compared it says that they differ", () => {
		const error = Object.assign(new Error("no"), { expected: { password: "other" }, actual: { password: VALUE } });

		expect(withoutNames(error)).toMatchObject({
			expected: { password: "***" },
			actual: { password: "*** (other value)" },
		});
	});
});
