/**
 * testurio/extend for the users of a component and for its author: what compiles, and what does not. The compiler
 * checks this, here against the sources and in tests/packages against the built packages with three compilers.
 */

import { Client, HttpProtocol, Server, type TestCaseBuilder, TestScenario, type TestScenarioConfig } from "testurio";
import {
	type Component,
	defineComponent,
	event,
	type HookSteps,
	isSecretField,
	type MessageOf,
	moduleError,
	timeLimit,
} from "testurio/extend";
import type { Component as InternalComponent } from "testurio/internal";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { kitServer } from "../kit/server.js";

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: { code: 201; body: { id: string } };
	};
}
const BUY = { method: "POST", path: "/buy" } as const;
const address = { host: "localhost", port: 0 };
const protocol = new HttpProtocol<Shop>();
const shop = kitServer("shop", { protocol, listenAddress: address });
const answer = () => ({ code: 201, body: { id: "1" } }) as const;

type Request = Shop["buy"]["request"];
type Light = "red" | "green" | { blink: number };
const tick = event<number, string>("tick");
const tock = event<number, never, { id: number }>("tock");
/** Names that come from the network: the root is wide, a name of it is narrow */
const metric = event<string | number, string>("metric");
const orders = metric.of<number>("orders");
const light = event<Light, string>("light");
const raw = event<unknown, string>("raw");

const isNumber = z.number();
const isHello = z.object({ hello: z.string() });
const isRed = z.literal("red");
const isOne = z.object({ method: z.literal("POST"), path: z.literal("/buy"), body: z.object({ n: z.literal(1) }) });

/** Never called: the names and the types of the steps are what counts */
type Steps = (test: TestCaseBuilder) => void;

describe("T-07: the users of a rebuilt Server", () => {
	it("T-07: the steps have the types of the service", () => {
		const right: Steps = (test) => {
			const mock = test.use(shop);
			mock
				.onRequest("buy", BUY)
				.assert("has a number", ({ body }) => {
					expectTypeOf(body.n).toEqualTypeOf<number>();
					return body.n > 0;
				})
				.mockResponse(({ body }) => ({ code: 201, body: { id: String(body.n) } }));
			mock.onRequest("buy", { ...BUY, matcher: ({ body }) => body.n > 0 }).delay(1);
			mock
				.onRequest("buy", BUY)
				.transform((request) => ({ ...request, body: { n: request.body.n + 1 } }))
				.drop();
			mock
				.waitRequest("buy", BUY)
				.transform(async (request) => ({ ...request, body: { n: 2 } }))
				.timeout(5)
				.drop();
			mock
				.onResponse("buy", BUY)
				.transform((response) => response)
				.drop();
			mock
				.onRequest("buy", BUY)
				.validate(isOne)
				.assert(({ body }) => {
					expectTypeOf(body.n).toEqualTypeOf<1>();
					return true;
				})
				.mockResponse(answer);
			expectTypeOf(shop.address.port).toEqualTypeOf<number>();
		};
		expectTypeOf(right).toBeFunction();
	});

	it("T-07: a wrong name, route, answer or message does not compile", () => {
		const wrong: Steps = (test) => {
			const mock = test.use(shop);
			// @ts-expect-error unknown operation
			mock.onRequest("sell", BUY);
			// @ts-expect-error wrong route
			mock.onRequest("buy", { method: "GET", path: "/buy" });
			// @ts-expect-error wrong answer
			mock.onRequest("buy", BUY).mockResponse(() => ({ code: 201, body: { id: 1 } }));
			const answered = mock.onRequest("buy", BUY).mockResponse(answer);
			// @ts-expect-error nothing after an answer
			answered.assert(() => true);
			const dropped = mock.onRequest("buy", BUY).drop();
			// @ts-expect-error nothing after drop()
			dropped.assert(() => true);
			// @ts-expect-error nothing after drop() of a wait
			mock.waitRequest("buy", BUY).drop().timeout(1);
			const ended = mock.onResponse("buy", BUY).drop();
			// @ts-expect-error nothing after drop() of a response
			ended.assert(() => true);
			// @ts-expect-error a message goes on, so transform() keeps its type
			mock.onRequest("buy", BUY).transform(() => 5);
			// @ts-expect-error the same in a wait
			mock.waitRequest("buy", BUY).transform(() => 5);
			// @ts-expect-error the same for a response
			mock.onResponse("buy", BUY).transform((response) => response.body);
			// @ts-expect-error a hook has no limit
			mock.onRequest("buy", BUY).timeout(5);
			// @ts-expect-error a schema for something else
			mock.onRequest("buy", BUY).validate(isNumber);
			// @ts-expect-error the request has no such field
			mock.onRequest("buy", BUY).assert((request) => request.body.m === 1);
			// @ts-expect-error no such step
			mock.onMessage("buy");
		};
		expectTypeOf(wrong).toBeFunction();
	});
});

describe("T-07: the author of a component", () => {
	it("T-07: events and their names", () => {
		const right = () => {
			event<number>("metric", { secret: true });
			expectTypeOf(orders).toEqualTypeOf<ReturnType<typeof metric.of<number>>>();
		};
		const wrong = () => {
			// @ts-expect-error a name cannot be about something that the event never has
			metric.of<boolean>("orders");
			// @ts-expect-error a name is not an option
			event<number>("metric", "orders");
			// @ts-expect-error unknown option
			event<number>("metric", { secrte: true });
			// @ts-expect-error a text is no flag
			event<number>("metric", { secret: "yes" });
		};
		expectTypeOf(right).toBeFunction();
		expectTypeOf(wrong).toBeFunction();
	});

	it("T-07: what start() and the steps get", () => {
		const author = () =>
			defineComponent({
				kind: "Clock",
				name: "clock",
				start: ({ emit, warn, testCase }) => {
					expectTypeOf(testCase).toEqualTypeOf<{ readonly id: string; readonly name: string } | undefined>();
					void emit(tick, 1).then((told) => {
						if (told.kind === "answer") expectTypeOf(told.answer).toEqualTypeOf<string>();
						if (told.kind === "pass") expectTypeOf(told.message).toEqualTypeOf<number>();
					});
					void emit(tock, 1, { id: 1 });
					// @ts-expect-error wrong message
					void emit(tick, "1");
					// @ts-expect-error where it comes from is missing
					void emit(tock, 1);
					void emit(metric.of("orders"), 5);
					// @ts-expect-error a message of the wrong type
					void emit(orders, "five");
					warn("clock/SLOW", "x");
					// @ts-expect-error a code of a module has its name
					warn("NO_MODULE", "x");
					return { rate: 5 };
				},
				testCase: { open: ({ state }) => ({ seen: state.rate }) },
				steps: (make) => ({
					set: (n: number) =>
						make.action("rate", async ({ state, own }) => {
							state.rate = n;
							expectTypeOf((await own()).seen).toEqualTypeOf<number>();
						}),
					read: () =>
						make
							.call("field", (): string | undefined => "x", { secret: true })
							.retry((value): value is undefined => value === undefined)
							.assert((value) => {
								expectTypeOf(value).toEqualTypeOf<string>();
								return true;
							}),
					type: () => make.action("field", () => {}, { secret: true }),
					see: () => make.check("field", () => {}, { secret: false }),
					onOrders: () =>
						make.on(orders).assert((n) => {
							expectTypeOf(n).toEqualTypeOf<number>();
							return true;
						}),
					// @ts-expect-error unknown option of an action
					typoOfAction: () => make.action("field", () => {}, { secrets: true }),
					// @ts-expect-error unknown option of a value
					typoOfCall: () => make.call("field", () => "x", { secrets: true }),
					// @ts-expect-error unknown field of the state
					unknownState: () => make.action("rate", ({ state }) => state.rates),
					// @ts-expect-error a wrong answer
					onTick: () => make.on(tick, { methods: ({ answer: reply }) => ({ say: () => reply(() => 5) }) }),
					// @ts-expect-error a value of an action is not a message that can be dropped
					dropped: () => make.call("field", () => "x").drop(),
					// @ts-expect-error nor changed
					changed: () => make.call("field", () => "x").transform((value) => value),
				}),
				expose: (state) => ({
					get rate() {
						return state().rate;
					},
				}),
				stop: (state) => {
					expectTypeOf(state.rate).toEqualTypeOf<number>();
				},
			});
		const right = () => expectTypeOf(author().rate).toEqualTypeOf<number>();
		expectTypeOf(right).toBeFunction();
	});

	it("T-07: transform() keeps the type of the message, and validate(schema) gives that of the schema", () => {
		const signals = () =>
			defineComponent({
				kind: "Signals",
				name: "signals",
				steps: (make) => ({
					onLight: () => make.on(light, { methods: ({ answer: reply }) => ({ reply }) }),
					waitLight: () => make.wait(light),
					onRaw: () => make.on(raw, { methods: ({ answer: reply }) => ({ reply }) }),
					waitRaw: () => make.wait(raw),
					// @ts-expect-error the flag of the first drafts
					onFlag: () => make.on(light, { passes: true }),
				}),
			});
		const uses: Steps = (test) => {
			const steps = test.use(signals());
			const isLight = (value: Light) => {
				expectTypeOf(value).toEqualTypeOf<Light>();
				return true;
			};
			// Narrower, one member of the union, later: the type stays that of the message
			steps
				.onLight()
				.transform(() => "red")
				.assert(isLight)
				.reply(() => "");
			steps
				.waitLight()
				.transform(async (value) => (value === "red" ? "green" : { blink: 1 }))
				.timeout(5)
				.assert(isLight);
			steps
				.onLight()
				.transform("described", (value) => value)
				.drop();
			steps.onLight().transform(() => {
				throw new Error("x");
			});
			// @ts-expect-error no member of the union
			steps.onLight().transform(() => "blue");
			// @ts-expect-error one of two results
			steps.waitLight().transform((value) => (value === "red" ? "green" : 5));
			// @ts-expect-error a wider type
			steps.onLight().transform((value): Light | undefined => value);
			// @ts-expect-error wider, and later
			steps.waitLight().transform(async (value): Promise<Light | undefined> => value);
			// @ts-expect-error a function without a result
			steps.onLight().transform(() => {});
			// Nobody has described it: everything may go on, and it stays unknown
			steps
				.onRaw()
				.transform(() => 5)
				.assert((value) => {
					expectTypeOf(value).toEqualTypeOf<unknown>();
					return true;
				})
				.reply(() => "");
			const described = steps.waitRaw().transform(() => 5);
			// @ts-expect-error unknown stays unknown
			described.assert((value) => value.toFixed() === "5");
			// The type of the schema, and the methods of the module stay
			steps
				.onRaw()
				.validate(isHello)
				.assert((value) => {
					expectTypeOf(value).toEqualTypeOf<{ hello: string }>();
					return true;
				})
				.reply(() => "");
			steps
				.waitRaw()
				.validate(isNumber)
				.timeout(5)
				.assert((value) => {
					expectTypeOf(value).toEqualTypeOf<number>();
					return true;
				});
			steps
				.onLight()
				.validate(isRed)
				.assert((value) => {
					expectTypeOf(value).toEqualTypeOf<"red">();
					return true;
				})
				.drop();
			// @ts-expect-error a schema for something else
			steps.onLight().validate(isNumber);
			const gone = steps.onLight().drop();
			// @ts-expect-error nothing after drop()
			gone.assert(() => true);
			// @ts-expect-error a hook has no limit
			steps.onLight().timeout(5);
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-07: a wrong definition or code does not compile", () => {
		const wrong = () => {
			// @ts-expect-error unknown option
			defineComponent({ kind: "K", name: "k", lifetme: "run", steps: () => ({}) });
			// @ts-expect-error unknown lifetime
			defineComponent({ kind: "K", name: "k", lifetime: "forever", steps: () => ({}) });
			// @ts-expect-error unknown role
			defineComponent({ kind: "K", name: "k", role: "serverr", steps: () => ({}) });
			// @ts-expect-error no steps
			defineComponent({ kind: "K", name: "k" });
			// @ts-expect-error a component has a name already
			defineComponent({ kind: "K", name: "k", steps: () => ({}), expose: () => ({ name: "x" }) }).name.toString();
			moduleError("a/B", "x", { fix: "y" });
			// @ts-expect-error a code of a module has its name
			moduleError("B", "x");
		};
		expectTypeOf(wrong).toBeFunction();
	});
});

describe("T-07: the newer parts of the interface", () => {
	it("T-07: a method of a module gets the message with the type that validate() has given it", () => {
		const orders = event<Request, number>("order");
		const till = () =>
			defineComponent({
				kind: "Till",
				name: "till",
				steps: (make) => ({
					onOrder: () =>
						make.on(orders, {
							methods: ({ answer }) => ({
								price<C>(this: C, of: (request: MessageOf<C> & Request) => number): void {
									answer<C>((request) => of(request));
								},
								reply: answer,
								plain: (of: (request: Request) => number) => answer((request) => of(request)),
							}),
						}),
				}),
			});
		const uses: Steps = (test) => {
			const steps = test.use(till());
			steps.onOrder().price(({ body }) => {
				expectTypeOf(body.n).toEqualTypeOf<number>();
				return body.n;
			});
			steps
				.onOrder()
				.validate(isOne)
				.price(({ body }) => {
					expectTypeOf(body.n).toEqualTypeOf<1>();
					return 1;
				});
			steps
				.onOrder()
				.validate(isOne)
				.reply(({ body }) => {
					expectTypeOf(body.n).toEqualTypeOf<1>();
					return 1;
				});
			steps.onOrder().plain(({ body }) => body.n);
			// @ts-expect-error a wrong answer
			steps.onOrder().price(() => "one");
			// @ts-expect-error the request has no such field
			steps.onOrder().price(({ body }) => body.m);
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-07: call() with a schema, secret, resources and label", () => {
		interface Sent {
			id: string;
		}
		const sent: z.ZodType<Sent, Sent> = z.object({ id: z.string() });
		const checks = {
			parse(value: unknown): asserts value is Sent {
				z.object({ id: z.string() }).parse(value);
			},
		};
		const isSent = (value: Sent) => {
			expectTypeOf(value).toEqualTypeOf<Sent>();
			return true;
		};
		const mail = () =>
			defineComponent({
				kind: "MailApi",
				name: "mail",
				resources: [{ dispose: async () => {} }],
				start: ({ fail }) => {
					fail(new Error("x"));
					return {};
				},
				steps: (make) => ({
					send: () => make.call("to ann", (): unknown => undefined, { schema: sent }),
					own: () => make.call("to ann", (): unknown => undefined, { schema: checks, secret: true }),
					onTick: () => make.on(tick, { label: "ann" }),
					waitTick: () => make.wait(tick, { label: "ann", strictOrder: true }),
					file: () =>
						make.action(({ attach }) => {
							attach({ name: "Log", contentType: "text/plain", path: "/log.txt" });
							// @ts-expect-error a file has a path
							attach({ name: "Log", contentType: "text/plain" });
						}),
					told: () =>
						make.action(async ({ emit }) => {
							expectTypeOf((await emit(tick, 1)).hasFailed).toEqualTypeOf<boolean>();
						}),
					// @ts-expect-error a schema has parse()
					noParse: () => make.call("x", () => 1, { schema: { pars: () => 1 } }),
					// @ts-expect-error unknown option beside a schema
					typo: () => make.call("x", () => 1, { schema: sent, secrte: true }),
					// @ts-expect-error a label is a text
					numbered: () => make.on(tick, { label: 5 }),
					// @ts-expect-error the option has no such name
					named: () => make.on(tick, { name: "ann" }),
				}),
			});
		const uses: Steps = (test) => {
			const steps = test.use(mail());
			steps.send().assert(isSent);
			steps.own().assert(isSent);
			steps
				.send()
				.retry((value) => value.id === "")
				.assert(isSent);
			// @ts-expect-error the schema gives no such field
			steps.send().assert((value) => value.status === "queued");
		};
		const wrong = () => {
			// @ts-expect-error a list of adapters
			defineComponent({ kind: "K", name: "k", resources: {}, steps: () => ({}) });
			// @ts-expect-error an adapter is an object
			defineComponent({ kind: "K", name: "k", resources: [5], steps: () => ({}) });
		};
		expectTypeOf(uses).toBeFunction();
		expectTypeOf(wrong).toBeFunction();
	});

	it("T-07: timeLimit() and isSecretField()", () => {
		const uses = () => {
			expectTypeOf(timeLimit(5)).toEqualTypeOf<number | undefined>();
			expectTypeOf(timeLimit(undefined)).toEqualTypeOf<number | undefined>();
			expectTypeOf(isSecretField({}, "password")).toEqualTypeOf<boolean>();
			// @ts-expect-error a limit is a number
			timeLimit("5");
			// @ts-expect-error the object that has the field comes first
			isSecretField("password");
		};
		expectTypeOf(uses).toBeFunction();
	});
});

describe("T-07: a module without start() or testCase, and names that a component has", () => {
	it("T-07: state and own() of a module that has neither are undefined", () => {
		const bare = () =>
			defineComponent({
				kind: "n",
				name: "n",
				steps: (make) => ({
					a: () =>
						make.action(({ state }) => {
							expectTypeOf(state).toEqualTypeOf<undefined>();
						}),
					b: () =>
						make.action(async ({ own }) => {
							expectTypeOf(await own()).toEqualTypeOf<undefined>();
						}),
				}),
			});
		expectTypeOf(bare).toBeFunction();
	});

	it("T-07: what testCase.open and start() give reaches the steps and the test", () => {
		const open = () =>
			defineComponent({
				kind: "n",
				name: "n",
				testCase: {
					open: ({ state }) => {
						expectTypeOf(state).toEqualTypeOf<undefined>();
						return 7;
					},
				},
				steps: (make) => ({ a: () => make.call("x", ({ own }) => own()) }),
			});
		const late = () =>
			defineComponent({
				kind: "n",
				name: "n",
				steps: (make) => ({ a: () => make.call("x", ({ state }) => state) }),
				start: () => 5,
			});
		const both = () =>
			defineComponent({
				kind: "n",
				name: "n",
				start: ({ warn }) => ({ warn, port: 5 }),
				testCase: {
					open: ({ state }) => state.port,
					close: (own, state) => {
						own.toFixed();
						state.port.toFixed();
					},
				},
				expose: (state) => ({
					get port() {
						return state().port;
					},
				}),
				steps: (make) => ({ a: () => make.call("x", async ({ own }) => await own()) }),
			});
		const isNumber = (value: number) => {
			expectTypeOf(value).toEqualTypeOf<number>();
			return true;
		};
		const uses: Steps = (test) => {
			test.use(open()).a().assert(isNumber);
			test.use(late()).a().assert(isNumber);
			test.use(both()).a().assert(isNumber);
			expectTypeOf(both().port).toEqualTypeOf<number>();
			expectTypeOf(both().name).toEqualTypeOf<string>();
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-07: expose cannot have a name or a kind", () => {
		class Address {
			port = 1;
			name = "x";
		}
		const wrong = () => {
			// @ts-expect-error a component has a name already
			defineComponent({ kind: "n", name: "n", expose: () => ({ name: 1 }), steps: () => ({}) });
			// @ts-expect-error and a kind
			defineComponent({ kind: "n", name: "n", expose: () => ({ kind: "x", port: 1 }), steps: () => ({}) });
			defineComponent({
				kind: "n",
				name: "n",
				start: () => 5,
				// @ts-expect-error also with a state
				expose: (state) => ({
					get name() {
						return String(state());
					},
				}),
				steps: () => ({}),
			});
			// @ts-expect-error or in a class
			defineComponent({ kind: "n", name: "n", expose: () => new Address(), steps: () => ({}) });
		};
		expectTypeOf(wrong).toBeFunction();
	});
});

describe("T-07: a scenario", () => {
	it("T-07: takes components of the kit, of testurio and objects for testurio/internal", () => {
		const uses = (written: InternalComponent<{ go(): void }>) => {
			const typed: Component = shop;
			const list: InternalComponent[] = [written];
			const api = new Client("api", { protocol, targetAddress: address });
			const native = new Server("native", { protocol, listenAddress: address });
			new TestScenario({ name: "s", components: [typed, shop, api, native, written] });
			new TestScenario({ name: "s", components: list });
			const config: TestScenarioConfig = { name: "s" };
			config.components?.push(shop, written);
			const inCase: Steps = (test) => {
				test.use(written).go();
				// @ts-expect-error no such step
				test.use(written).stop();
			};
			// @ts-expect-error not a component
			new TestScenario({ name: "s", components: [{ name: "x" }] });
			return inCase;
		};
		expectTypeOf(uses).toBeFunction();
	});
});

describe("T-08: validate(schema) of a hook of a module", () => {
	type Mail = { id: string; status: "new" | "paid" };
	type Tree = { v: number; kids: Tree[] };
	class Money {
		#cents = 1;
		cents() {
			return this.#cents;
		}
	}
	type Order = {
		kind: "a";
		n: number;
		list: { id: number }[];
		at: Date;
		money: Money;
		opt?: { a: number };
		map: Map<string, number>;
	};
	type Hook<T> = HookSteps<T, { reply(text: string): void }, object>;
	const Part = z.object({ status: z.literal("new") });
	const Whole = z.object({ id: z.string(), status: z.literal("new") });

	it("T-08: only the schema decides the type, and what goes on is a whole message of the module", () => {
		const uses = (mail: Hook<Mail>) => {
			mail
				.validate(Part)
				.assert((message) => {
					expectTypeOf(message).toEqualTypeOf<{ status: "new" }>();
				})
				.reply("a");
			mail
				.validate(Whole)
				.transform((message) => ({ ...message, status: "paid" }))
				.assert((message) => {
					expectTypeOf(message).toEqualTypeOf<Mail>();
				})
				.reply("a");
			mail
				.validate()
				.transform((message) => message)
				.assert((message) => {
					expectTypeOf(message).toEqualTypeOf<Mail>();
				});
			// @ts-expect-error id would be lost
			mail.validate(Part).transform(({ status }) => ({ status }));
			// @ts-expect-error it is there, but the type does not know it
			mail.validate(Part).transform((message) => message);
			// @ts-expect-error no schema
			mail.validate({ check: () => true });
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-08: takes every schema that can fit the message", () => {
		const TreeSchema: z.ZodType<Tree, Tree> = z.lazy(() => z.object({ v: z.number(), kids: z.array(TreeSchema) }));
		const uses = (
			order: Hook<Order>,
			either: Hook<Order | { kind: "b"; x: 1 }>,
			tree: Hook<Tree>,
			any: Hook<unknown>
		) => {
			order.validate(z.object({ n: z.literal(1), more: z.string() }));
			order.validate(z.object({ n: z.coerce.number(), at: z.date(), money: z.instanceof(Money) }));
			order.validate(z.object({ map: z.map(z.string(), z.number()), opt: z.object({ a: z.number() }) }));
			order.validate(z.object({ list: z.array(z.object({ id: z.number(), name: z.string() })) }));
			order.validate(z.any());
			order.validate({ parse: (data: unknown) => Number(data) });
			either.validate(z.object({ kind: z.literal("b") }));
			either.validate(z.object({ kind: z.enum(["a", "b", "c"]) }));
			tree.validate(TreeSchema).assert(({ kids }) => kids[0]?.kids[0]?.v === 1);
			tree.validate(z.object({ kids: z.array(z.object({ v: z.number() })) }));
			any.validate(z.number()).assert((value) => value > 1);
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-08: refuses a schema for something else", () => {
		const wrong = (order: Hook<Order>, either: Hook<Order | { kind: "b"; x: 1 }>) => {
			// @ts-expect-error the message is an object
			order.validate(z.number());
			// @ts-expect-error n is a number
			order.validate(z.object({ n: z.string() }));
			// @ts-expect-error the kind is "a"
			order.validate(z.object({ kind: z.literal("b") }));
			// @ts-expect-error neither kind
			either.validate(z.object({ kind: z.literal("c") }));
			// @ts-expect-error the id of an entry is a number
			order.validate(z.object({ list: z.array(z.object({ id: z.string() })) }));
		};
		expectTypeOf(wrong).toBeFunction();
	});

	it("T-08: in a generic module, where the type of the message is not known yet", () => {
		const checked = <T>(schema: z.ZodType<T, T>, hook: Hook<T>) => hook.validate(schema);
		const uses = (mail: Hook<{ id: string }>) => {
			checked(z.object({ id: z.string() }), mail).assert(({ id }) => id !== "");
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-14: a field with the type z.ZodType<T> means T, a converted one says nothing", () => {
		const Name: z.ZodType<string> = z.string();
		const Size: z.ZodType<number> = z.number();
		const uses = (mail: Hook<{ id: string; from: string }>, any: Hook<unknown>) => {
			mail.validate(z.object({ id: Name })).assert((message) => {
				expectTypeOf(message).toEqualTypeOf<{ id: string }>();
			});
			any.validate(z.object({ id: Name })).assert(({ id }) => id !== "");
			any.validate(z.object({ id: z.coerce.number().default(1) })).assert(({ id }) => {
				expectTypeOf(id).toEqualTypeOf<unknown>();
			});
			// @ts-expect-error the id is a text
			mail.validate(z.object({ id: Size }));
		};
		expectTypeOf(uses).toBeFunction();
	});

	it("T-13: a schema with the type z.ZodType<T> means T", () => {
		const Id: z.ZodType<{ id: string }> = z.object({ id: z.string() });
		const Text: z.ZodType<string> = z.string();
		const uses = (mail: Hook<{ id: string; from: string }>, any: Hook<unknown>) => {
			mail.validate(Id).assert((message) => {
				expectTypeOf(message).toEqualTypeOf<{ id: string }>();
			});
			any.validate(Id).assert(({ id }) => id !== "");
			// @ts-expect-error the message is no text
			mail.validate(Text);
			// @ts-expect-error the schema does not name it
			mail.validate(Id).assert(({ from }) => from !== "");
		};
		const checked = <T>(schema: z.ZodType<T>, hook: Hook<T>) => hook.validate(schema);
		const helper = (mail: Hook<{ id: string }>) => {
			checked(Id, mail).assert(({ id }) => id !== "");
		};
		const mail = () =>
			defineComponent({
				kind: "Mail",
				name: "mail",
				steps: (make) => ({ sent: () => make.call("mail", () => ({}), { schema: Id }) }),
			});
		const calls = (test: TestCaseBuilder) => {
			test
				.use(mail())
				.sent()
				.assert((sent) => {
					expectTypeOf(sent).toEqualTypeOf<{ id: string }>();
					return true;
				});
		};
		expectTypeOf([uses, helper, calls]).toBeArray();
	});

	it("T-08: call() with a schema has the type that the schema accepts, and without one that of the function", () => {
		const Sent = z.object({ id: z.string(), tries: z.array(z.string()).default([]) });
		const mail = () =>
			defineComponent({
				kind: "Mail",
				name: "mail",
				steps: (make) => ({
					checked: () => make.call("a", async (): Promise<unknown> => 1, { schema: Sent }),
					part: () => make.call("b", () => ({ id: "a", more: 1 }), { schema: Sent }),
					converted: () => make.call("c", async () => Sent.parse(await 1)),
					own: () => make.call("d", () => ({ id: "a" }), { schema: { parse: () => 5 } }),
				}),
			});
		const uses: Steps = (test) => {
			const steps = test.use(mail());
			for (const call of [steps.checked(), steps.part()]) {
				call.assert((sent) => {
					expectTypeOf(sent).toEqualTypeOf<{ id: string; tries?: string[] | undefined }>();
				});
				// @ts-expect-error the default is not filled in
				call.assert(({ tries }) => tries.length === 0);
			}
			steps.converted().assert(({ tries }) => tries.length === 0);
			steps.own().assert((sent) => {
				expectTypeOf(sent).toEqualTypeOf<{ id: string }>();
			});
		};
		expectTypeOf(uses).toBeFunction();
	});
});
