/**
 * Checks with a schema in a component of testurio/extend: the automatic one of each message, and validate().
 */

import { setTimeout as sleep } from "node:timers/promises";
import {
	Client,
	HttpProtocol,
	type HttpResponse,
	type SchemaLike,
	Server,
	type TestCaseResult,
	TestScenario,
	testCase,
} from "testurio";
import { defineComponent, event, type ModuleContext } from "testurio/extend";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { kitServer } from "../kit/server";

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: HttpResponse<{ n: number; note?: string }>;
	};
}
type Request = Shop["buy"]["request"];
const BUY = { method: "POST", path: "/buy" } as const;
const listenAddress = { host: "127.0.0.1", port: 0 };
const http = () => new HttpProtocol<Shop>();

const requestSchema = z.object({
	method: z.literal("POST"),
	path: z.literal("/buy"),
	body: z.object({ n: z.number().positive() }),
});
const responseSchema = z.object({ code: z.literal(201), body: z.object({ n: z.number().positive() }) });
/** What a schema returns is not used: the message stays */
const addTwenty: SchemaLike<Request> = { parse: (value: Request) => ({ ...value, body: { n: value.body.n + 20 } }) };

const SCHEMAS = { request: requestSchema, response: responseSchema };
const schemaOf = (_operation: string, kind: string): SchemaLike | undefined =>
	kind === "request" || kind === "response" ? SCHEMAS[kind] : undefined;

const plain = (text = "") => text.replace(/(localhost|\[::1\]|127\.0\.0\.1):\d+/g, "HOST");

interface Given {
	/** The schema function of the module */
	schema?: (operation: string, kind: string) => SchemaLike | undefined;
	/** Steps after the request is sent */
	late?: (shop: Steps) => void;
}
type Steps = NonNullable<ReturnType<typeof kitServer<HttpProtocol<Shop>>>["~testurio"]["steps"]>;

/** One request with `n` through a rebuilt Server, as a mock or before a backend that answers with what it gets */
async function exchange(
	n: number,
	{ schema, late }: Given,
	hooks: (shop: Steps) => void,
	mode: "mock" | "proxy" = "mock",
	answer = n
) {
	const back = new Server("back", { protocol: http(), listenAddress });
	const shop = kitServer("shop", {
		protocol: http(),
		listenAddress,
		schema,
		...(mode === "proxy" && { targetAddress: () => back.address }),
	});
	const api = new Client("api", { protocol: http(), targetAddress: () => shop.address });
	const got: number[] = [];
	const scenario = new TestScenario({
		name: "s",
		timeout: 600,
		components: mode === "proxy" ? [back, shop, api] : [shop, api],
	});
	const { testCases } = await scenario.run(
		testCase("one", (test) => {
			if (mode === "proxy") {
				test
					.use(back)
					.onRequest("buy", BUY)
					.mockResponse((request) => {
						got.push(request.body?.n ?? Number.NaN);
						return { code: 201, body: { n: answer } };
					});
			}
			hooks(test.use(shop));
			test.use(api).request("buy", { ...BUY, body: { n } });
			late?.(test.use(shop));
			test.use(api).onResponse("buy");
		})
	);
	return { result: testCases[0], got };
}
const failureOf = ({ status, failure, error }: TestCaseResult) => ({
	status,
	code: failure?.code,
	error: plain(error),
});

describe("T-06: the automatic check", () => {
	it("T-06: a message that the schema of the module refuses fails before any hook runs", async () => {
		const seen: number[] = [];
		const { result } = await exchange(-1, { schema: schemaOf }, (shop) => {
			shop
				.onRequest("buy", BUY)
				.assert((request) => {
					seen.push(request.body.n);
					return true;
				})
				.mockResponse(() => ({ code: 201, body: { n: 1 } }));
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain("Auto-validation");
		expect(result.error).toContain('request "buy"');
		expect(seen).toEqual([]);
	});

	it("T-06: a message that passes is checked by the schema of its kind and operation", async () => {
		const asked: string[] = [];
		const { result } = await exchange(
			1,
			{
				schema: (operation, kind) => {
					asked.push(`${kind} ${operation}`);
					return schemaOf(operation, kind);
				},
			},
			(shop) => shop.onRequest("buy", BUY).mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		expect(result.error).toBeUndefined();
		expect(asked).toEqual(["request buy"]);
	});

	it("T-06: the response of a backend is checked too", async () => {
		const { result } = await exchange(
			1,
			{ schema: schemaOf },
			(shop) => shop.onResponse("buy", BUY).assert(() => true),
			"proxy",
			-1
		);

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain("Auto-validation");
		expect(result.error).toContain('response "buy"');
	});

	it("T-06: without a schema for a message nothing is checked", async () => {
		const { result } = await exchange(-1, { schema: () => undefined }, (shop) =>
			shop.onRequest("buy", BUY).mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		expect(result.error).toBeUndefined();
	});

	it("T-06: it fails with the text of the native Server, without the words of the library once more", async () => {
		const native = new Server("shop", {
			protocol: new HttpProtocol({ schema: { buy: SCHEMAS } }),
			listenAddress,
		});
		const api = new Client("api", { protocol: http(), targetAddress: () => native.address });
		const { testCases } = await new TestScenario({ name: "s", timeout: 600, components: [native, api] }).run(
			testCase("one", (test) => {
				test
					.use(native)
					.onRequest("buy", BUY)
					.mockResponse(() => ({ code: 201, body: { n: 1 } }));
				test.use(api).request("buy", { ...BUY, body: { n: -1 } });
				test.use(api).onResponse("buy");
			})
		);
		const { result } = await exchange(-1, { schema: schemaOf }, (shop) =>
			shop.onRequest("buy", BUY).mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		const expected = failureOf(testCases[0]);
		const rebuilt = failureOf(result);
		// D-38: the list of the library under "Caused by" is left out. D-43: the hook is named, with its line
		const causedBy = /\n {2}Caused by: \[[\s\S]*?\n\]/;
		const at =
			/At: test case "one", step 1\/3 onRequest\("buy"\), Server "shop", tests\/integration\/extend-validation\.integration\.test\.ts:\d+:\d+/;
		expect(expected.error).toMatch(causedBy);
		expect(rebuilt.error).toMatch(at);
		expect({ ...rebuilt, error: rebuilt.error.replace(at, 'At: test case "one"') }).toEqual({
			...expected,
			error: expected.error.replace(causedBy, ""),
		});
	});
});

describe("T-06: validate()", () => {
	it("T-06: without an argument it uses the schema of the module", async () => {
		const { result } = await exchange(1, { schema: schemaOf }, (shop) =>
			shop
				.onRequest("buy", BUY)
				.validate()
				.mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		expect(result.error).toBeUndefined();
		expect(result.status).toBe("passed");
	});

	it("T-06: without an argument and without a schema it is ERR_NO_SCHEMA", async () => {
		const { result } = await exchange(1, {}, (shop) =>
			shop
				.onRequest("buy", BUY)
				.validate()
				.mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		expect(result.failure?.code).toBe("ERR_NO_SCHEMA");
		expect(result.error).toContain('"buy"');
	});

	it("T-06: the functions after validate(schema) get the message, and not what the schema returns", async () => {
		const seen: number[] = [];
		const { result } = await exchange(1, {}, (shop) =>
			shop
				.onRequest("buy", BUY)
				.validate(addTwenty)
				.assert((request) => {
					seen.push(request.body.n);
					return true;
				})
				.mockResponse((request) => ({ code: 201, body: { n: request.body.n } }))
		);

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([1]);
	});

	it("T-06: as a proxy the message goes on, and not what validate(schema) returns", async () => {
		const { result, got } = await exchange(
			1,
			{},
			(shop) =>
				shop
					.onRequest("buy", BUY)
					.validate(addTwenty)
					.transform((request) => request),
			"proxy"
		);

		expect(result.error).toBeUndefined();
		expect(got).toEqual([1]);
	});

	it("T-06: a message that validate(schema) refuses is ERR_VALIDATION", async () => {
		const { result } = await exchange(-1, {}, (shop) =>
			shop
				.onRequest("buy", BUY)
				.validate(requestSchema)
				.mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain('"buy"');
		expect(result.error).not.toContain("Caused by");
		expect(result.error).toContain('step 1/3 onRequest("buy"), Server "shop", ');
	});

	it("T-06: a wait checks the same way", async () => {
		const late = (shop: Steps) => {
			shop.waitRequest("buy", BUY).validate(requestSchema);
		};
		const { result } = await exchange(-1, { late }, (shop) =>
			shop.onRequest("buy", BUY).mockResponse(() => ({ code: 201, body: { n: 1 } }))
		);

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain('"buy"');
	});
});

/** Whose error a message of a wrong form is, D-16. Two test cases at once: A, whose step sends it, and B */
describe("T-06: a wrong message with two test cases at once", () => {
	const line = event<unknown>("line");
	const numbers = {
		parse: (value: unknown) => {
			if (typeof value !== "number") throw new Error("expected a number");
			return value;
		},
	};

	async function failures(body: (box: Lines) => void, init?: (box: Lines) => void) {
		let whole: ModuleContext | undefined;
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: (context) => {
				whole = context;
			},
			schema: () => numbers,
			steps: (make) => ({
				/** From this step */
				send: () =>
					make.action("wrong", async ({ emit }) => {
						await sleep(20);
						await emit(line, "x").catch(() => {});
					}),
				/** From start(), so it is of no test case */
				sendOutside: () =>
					make.action("wrong", async () => {
						await sleep(20);
						await whole?.emit(line, "x").catch(() => {});
					}),
				onLine: () => make.on(line),
				waitLine: () => make.wait(line),
				idle: () => make.action(() => sleep(60)),
			}),
		});
		const scenario = new TestScenario({ name: "s", timeout: 600, components: [box] });
		if (init) scenario.init((test) => init(test.use(box)));
		const { testCases } = await scenario.run(
			testCase("A", (test) => {
				body(test.use(box));
				test.use(box).idle();
			}),
			testCase("B", (test) => test.use(box).idle())
		);
		for (const { error } of testCases) expect(error ?? "").not.toContain("Caused by");
		return testCases.map(({ failure }) => failure?.code ?? "passed");
	}
	interface Lines {
		send(): void;
		sendOutside(): void;
		onLine(): void;
		waitLine(): { timeout(ms: number): unknown };
		idle(): void;
	}
	const hook = (box: Lines) => box.onLine();
	const ONLY_A = ["ERR_VALIDATION", "passed"];
	const BOTH = ["ERR_VALIDATION", "ERR_VALIDATION"];

	it.each<[string, (box: Lines) => void, ((box: Lines) => void)?]>([
		[
			"a hook",
			(box) => {
				box.onLine();
				box.send();
			},
		],
		[
			"a wait",
			(box) => {
				box.send();
				box.waitLine().timeout(500);
			},
		],
		["a hook of init()", (box) => box.send(), hook],
		["no hook and no wait", (box) => box.send()],
	])("T-06: of a step, with %s, breaks its own test case only", async (_, body, init) => {
		expect(await failures(body, init)).toEqual(ONLY_A);
	});

	it.each<[string, string[], (box: Lines) => void, ((box: Lines) => void)?]>([
		[
			"a hook breaks that test case",
			ONLY_A,
			(box) => {
				box.onLine();
				box.sendOutside();
			},
		],
		[
			"a wait breaks that test case",
			ONLY_A,
			(box) => {
				box.sendOutside();
				box.waitLine().timeout(500);
			},
		],
		["a hook of init() breaks all that run", BOTH, (box) => box.sendOutside(), hook],
		["nothing that takes it breaks all that run", BOTH, (box) => box.sendOutside()],
	])("T-06: of start(), with %s", async (_, expected, body, init) => {
		expect(await failures(body, init)).toEqual(expected);
	});
});

/** A check in a function of the test or of the module, which returns nothing. The native components keep the message */
describe("T-06: a schema whose parse() returns nothing", () => {
	interface Parcel {
		n: number;
		keep: string;
	}
	const PARCEL: Parcel = { n: 1, keep: "me" };
	const checks: SchemaLike = {
		parse: (value) => {
			if (!Object.is(Object(value).n, 1)) throw new Error("not 1");
			return undefined;
		},
	};
	const parcel = event<Parcel, Parcel>("parcel");
	const ROLES = ["client", "server", "proxy", "resource"] as const;
	type Role = (typeof ROLES)[number];

	/** What the functions of the test and the module see of one parcel */
	async function pass(role: Role, mode: "on" | "wait", from: "module" | "call") {
		const seen: unknown[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			role,
			schema: () => (from === "module" ? checks : undefined),
			steps: (make) => ({
				send: () =>
					make.action(async ({ emit }) => {
						const outcome = await emit(parcel, PARCEL);
						if (outcome.kind === "pass") seen.push(outcome.message);
					}),
				on: () => make.on(parcel),
				wait: () => make.wait(parcel),
			}),
		});
		const scenario = new TestScenario({ name: "s", timeout: 600, components: [box] });
		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				const steps = test.use(box);
				if (mode === "wait") steps.send();
				const chain = mode === "on" ? steps.on() : steps.wait();
				// As in JavaScript: the types want a schema that gives the message
				const checked: typeof chain =
					from === "module" ? chain.validate() : Reflect.apply(chain.validate, chain, [checks]);
				checked.assert("has all fields", (message) => {
					seen.push(message);
					return true;
				});
				if (mode === "on") steps.send();
			})
		);
		return { error: testCases[0].error, seen };
	}

	const CASES = ROLES.flatMap((role) =>
		(["on", "wait"] as const).flatMap((mode) =>
			(["module", "call"] as const).map((from) => [role, mode, from] as const)
		)
	);
	it.each(CASES)("T-06: role %s, %s(), schema of the %s: the message stays", async (role, mode, from) => {
		const { error, seen } = await pass(role, mode, from);

		expect(error).toBeUndefined();
		// The function of the test, and what goes on
		expect(seen).toEqual([PARCEL, PARCEL]);
	});

	it("T-06: the message stays also when the schema returns null", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				send: () => make.action(async ({ emit }) => void (await emit(nullable, { n: 1 }))),
				on: () => make.on(nullable),
			}),
		});
		const seen: unknown[] = [];
		const { passed } = await new TestScenario({ name: "s", components: [box] }).run(
			testCase("one", (test) => {
				test
					.use(box)
					.on()
					.validate({ parse: () => null })
					.assert((message) => {
						seen.push(message);
						return true;
					});
				test.use(box).send();
			})
		);
		expect({ passed, seen }).toEqual({ passed: true, seen: [{ n: 1 }] });
	});
	const nullable = event<{ n: number } | null>("nullable");
});
