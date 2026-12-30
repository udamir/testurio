/**
 * Several hooks for one message: the same test with the native `Server` and with the one rebuilt with
 * testurio/extend, and what `emit()` of a module returns.
 */

import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { TcpProtocol } from "@testurio/protocol-tcp";
import {
	AsyncClient,
	AsyncServer,
	Client,
	HttpProtocol,
	type HttpResponse,
	Publisher,
	type SchemaLike,
	Server,
	Subscriber,
	type TestCaseBuilder,
	type TestResult,
	TestScenario,
	testCase,
} from "testurio";
import { defineComponent, event, type Outcome } from "testurio/extend";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { listen } from "../helpers/http-peers";
import { act } from "../helpers/run-case";
import { kitAsyncServer } from "../kit/async-server";
import { kitAsyncClient, kitSubscriber } from "../kit/rest";
import { kitServer } from "../kit/server";
import { createFakeMQAdapter, createInMemoryBroker } from "../mocks/fakeMQAdapter";

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: HttpResponse<{ answer?: number; back?: number }>;
	};
}
type Request = Shop["buy"]["request"];
type Response = Shop["buy"]["response"];
const BUY = { method: "POST", path: "/buy" } as const;
const HOST = "127.0.0.1";
const listenAddress = { host: HOST, port: 0 };
const http = () => new HttpProtocol<Shop>({ timeout: 250 });

interface Item {
	n: number;
}
/** A hook or a wait, as the cases use it */
interface Hook {
	transform(change: (message: Item) => Item): Hook;
	assert(description: string, check: (message: Item) => boolean): Hook;
	validate(schema: SchemaLike<Item>): Hook;
	drop(): void;
	answer(make: (message: Item) => number): void;
}
/** Of the native or of the rebuilt server */
interface Chain {
	transform(change: (request: Request) => Request): Chain;
	assert(description: string, check: (request: Request) => boolean): Chain;
	validate(schema: SchemaLike<Request>): Chain;
	drop(): void;
	mockResponse(answer: (request: Request) => Response): void;
}
type Route = typeof BUY & { matcher?: (request: Request) => boolean };
interface Shopping {
	onRequest(operation: "buy", route: Route): Chain;
	waitRequest(operation: "buy", route: Route): Chain;
}

const itemOf = ({ body }: Request): Item => ({ n: body?.n ?? Number.NaN });
const withBody = (request: Request, body: Item): Request => ({ ...request, body });

/** The functions of the cases work with { n }, those of HTTP get it as the body */
const inBody = (chain: Chain): Hook => ({
	transform: (change) => inBody(chain.transform((request) => withBody(request, change(itemOf(request))))),
	assert: (description, check) => inBody(chain.assert(description, (request) => check(itemOf(request)))),
	validate: (schema) =>
		inBody(
			chain.validate({ parse: (value: Request) => withBody(value, schema.parse?.(itemOf(value)) ?? itemOf(value)) })
		),
	drop: () => chain.drop(),
	answer: (make) => chain.mockResponse((request) => ({ code: 201, body: { answer: make(itemOf(request)) } })),
});

/** A new hook or wait each time. `log` gets what the matcher of the hook sees; `takes` is what it returns */
interface Hooks {
	on(log?: string[], takes?: boolean): Hook;
	wait(log?: string[]): Hook;
}

const route = (log?: string[], takes = true): Route =>
	log
		? {
				...BUY,
				matcher: (request) => {
					log.push(`matcher ${itemOf(request).n}`);
					return takes;
				},
			}
		: BUY;

const hooksOf = (shop: Shopping): Hooks => ({
	on: (log, takes) => inBody(shop.onRequest("buy", route(log, takes))),
	wait: (log) => inBody(shop.waitRequest("buy", route(log))),
});

/** n of the message is 1 for each hook that gets the original one. `log`: what a function has seen, in the order */
const change = (hook: Hook, log: string[], by = 8) =>
	hook.transform((message) => {
		log.push(`transform ${message.n}`);
		return { n: message.n + by };
	});
const answer = (hook: Hook, log: string[], name = "answer") =>
	hook.answer((message) => {
		log.push(`${name} ${message.n}`);
		return message.n;
	});
const see = (hook: Hook, log: string[], isGood = true) =>
	hook.assert("look", (message) => {
		log.push(`assert ${message.n}`);
		return isGood;
	});
const boom = (hook: Hook, log: string[]) =>
	hook.transform((message) => {
		log.push(`throws ${message.n}`);
		throw new Error("boom");
	});
const schema: SchemaLike<Item> = { parse: ({ n }: Item) => ({ n: n + 20 }) };

interface Case {
	/** Hooks for each test case */
	init?: (hooks: Hooks, log: string[]) => void;
	/** Before the request is sent */
	steps?: (hooks: Hooks, log: string[]) => void;
	/** After it, for waits */
	late?: (hooks: Hooks, log: string[]) => void;
}

const WATCHING: Record<string, Case> = {
	"transform, then assert in a second hook": {
		steps: (s, log) => {
			change(s.on(), log);
			see(s.on(log), log);
		},
	},
	"two transform()": {
		steps: (s, log) => {
			change(s.on(), log);
			change(s.on(log), log, 70);
		},
	},
	"two transform() in one chain": {
		steps: (s, log) => {
			change(change(s.on(), log), log, 70);
		},
	},
	"validate(schema) changes nothing, then a second hook": {
		steps: (s, log) => {
			s.on().validate(schema);
			see(s.on(log), log);
		},
	},
	"transform in the wait, then a hook": {
		late: (s, log) => {
			change(s.wait(), log);
			see(s.on(log), log);
		},
	},
	"a hook, then transform in the wait": {
		steps: (s, log) => {
			see(s.on(log), log);
		},
		late: (s, log) => {
			change(s.wait(), log);
		},
	},
	"hooks of init() and of the test case": {
		init: (s, log) => {
			change(s.on(), log);
		},
		steps: (s, log) => {
			change(s.on(log), log, 70);
		},
	},
	"transform throws, then a second hook": {
		steps: (s, log) => {
			boom(s.on(), log);
			see(s.on(log), log);
		},
	},
	"assert fails, then transform": {
		steps: (s, log) => {
			see(s.on(), log, false);
			change(s.on(log), log);
		},
	},
	"an unused hook beside it": {
		steps: (s, log) => {
			change(s.on(), log);
			s.on(log, false);
		},
	},
};

const DROPPING: Record<string, Case> = {
	"transform, then drop()": {
		steps: (s, log) => {
			change(s.on(), log);
			s.on(log).drop();
		},
	},
	"drop(), then a second hook": {
		steps: (s, log) => {
			s.on().drop();
			see(s.on(log), log);
		},
	},
	"drop() of init(), transform of the test case": {
		init: (s) => {
			s.on().drop();
		},
		steps: (s, log) => {
			change(s.on(log), log);
		},
	},
};

const ANSWERING: Record<string, Case> = {
	"transform, then an answer": {
		steps: (s, log) => {
			change(s.on(), log);
			answer(see(s.on(log), log), log);
		},
	},
	"transform in the wait, then an answer": {
		late: (s, log) => {
			change(s.wait(), log);
			answer(s.on(log), log);
		},
	},
	"an answer, then transform in the wait": {
		steps: (s, log) => {
			answer(s.on(), log);
		},
		late: (s, log) => {
			change(s.wait(log), log);
		},
	},
	"transform, then an answer in the wait": {
		steps: (s, log) => {
			change(s.on(), log);
		},
		late: (s, log) => {
			answer(s.wait(log), log);
		},
	},
	"transform and an answer in one chain": {
		steps: (s, log) => {
			answer(change(s.on(), log), log);
		},
	},
	"two transform(), then an answer": {
		steps: (s, log) => {
			change(s.on(), log);
			change(s.on(), log, 70);
			answer(s.on(log), log);
		},
	},
	"validate(schema) changes nothing, then an answer": {
		steps: (s, log) => {
			s.on().validate(schema);
			answer(s.on(log), log);
		},
	},
	"assert, then an answer": {
		steps: (s, log) => {
			see(s.on(), log);
			answer(s.on(log), log);
		},
	},
	"transform, then drop(), then an answer": {
		steps: (s, log) => {
			change(s.on(), log);
			s.on(log).drop();
			answer(s.on(), log);
		},
	},
	"two answers": {
		steps: (s, log) => {
			answer(s.on(log), log, "first");
			answer(s.on(log), log, "second");
		},
	},
	"transform of the test case, answer of init()": {
		init: (s, log) => {
			answer(s.on(), log);
		},
		steps: (s, log) => {
			change(s.on(log), log);
		},
	},
	"transform of init(), answer of the test case": {
		init: (s, log) => {
			change(s.on(), log);
		},
		steps: (s, log) => {
			answer(s.on(log), log);
		},
	},
	"transform throws, then an answer": {
		steps: (s, log) => {
			boom(s.on(), log);
			answer(s.on(log), log);
		},
	},
	"assert fails, then an answer": {
		steps: (s, log) => {
			see(s.on(), log, false);
			answer(s.on(log), log);
		},
	},
	"transform, then an answer that throws": {
		steps: (s, log) => {
			change(s.on(), log);
			s.on(log).answer(() => {
				throw new Error("boom");
			});
		},
	},
};

type Kind = "native" | "rebuilt";
type Mode = "mock" | "proxy";

const plain = (text = "") =>
	stripVTControlCharacters(text)
		.replace(/(localhost|\[::1\]|127\.0\.0\.1):\d+/g, "HOST")
		.replace(/\.test\.ts:\d+:\d+/g, ".test.ts:LINE");

async function outcome(kind: Kind, mode: Mode, { init, steps, late }: Case) {
	const log: string[] = [];
	/** What the client got */
	const got: unknown[] = [];
	const back = new Server("back", { protocol: http(), listenAddress });
	const options = {
		protocol: http(),
		listenAddress,
		...(mode === "proxy" && { targetAddress: () => back.address }),
	};
	const native = new Server("shop", options);
	const rebuilt = kitServer("shop", options);
	const shop = kind === "native" ? native : rebuilt;
	const api = new Client("api", { protocol: http(), targetAddress: () => shop.address });
	const scenario = new TestScenario({ name: "s", timeout: 600, components: [back, shop, api] });
	const hooks = (test: TestCaseBuilder) => hooksOf(kind === "native" ? test.use(native) : test.use(rebuilt));
	if (init) scenario.init((test) => init(hooks(test), log));
	const { testCases, warnings = [] } = await scenario.run(
		testCase("one", (test) => {
			if (mode === "proxy") {
				test
					.use(back)
					.onRequest("buy", BUY)
					.mockResponse((request) => ({ code: 201, body: { back: request.body?.n } }));
			}
			steps?.(hooks(test), log);
			test.use(api).request("buy", { ...BUY, body: { n: 1 } });
			late?.(hooks(test), log);
			test
				.use(api)
				.onResponse("buy")
				.assert((response) => {
					got.push(response.code, response.code === 201 ? response.body : "");
					return true;
				});
		})
	);
	const [one] = testCases;
	return {
		status: one.status,
		code: one.failure?.code,
		error: plain(one.error),
		got,
		log,
		warnings: [...one.warnings, ...warnings].map(({ code }): string => code).sort(),
		steps: one.steps.map(({ status }) => status),
	};
}

type Seen = Awaited<ReturnType<typeof outcome>>;

/** D-43: the number of the hook of the case that fails. The native Server does not say which hook it was */
const FAILING_HOOKS: Record<string, number> = {
	"transform throws, then a second hook": 1,
	"assert fails, then transform": 1,
	"transform throws, then an answer": 1,
	"assert fails, then an answer": 1,
	"transform, then an answer that throws": 2,
};

/** What the rebuilt server does in another way than the native one: D-43, and the last table of D-14 */
function expectedOfRebuilt(mode: Mode, title: string, native: Seen): Seen {
	const expected = { ...native };
	const failing = FAILING_HOOKS[title];
	// As a proxy an answer of the second hook is not asked for, so nothing fails
	if (failing && native.error !== "") {
		// As a proxy the hook of the backend is the first step of the test case
		const step = failing + (mode === "proxy" ? 1 : 0);
		const at = 'At: test case "one", ';
		expect(native.error).toContain(at);
		expected.error = native.error.replace(
			at,
			`${at}step ${step}/${native.steps.length} onRequest("buy"), Server "shop", `
		);
	}
	// A module that has a proxy role warns about nothing
	const warnings = native.warnings.filter((code) => !code.includes("UNEXPECTED"));
	if (mode === "proxy") return expected;
	// None answers and a check of the first hook fails: the native Server answers 500
	if (title === "assert fails, then transform") return { ...expected, got: [404, ""], warnings };
	// A hook took the request and none answered: the native Server warns
	return native.got[0] === 404 ? { ...expected, warnings } : expected;
}

describe.each<Mode>(["mock", "proxy"])("T-26: several hooks for one request, Server as a %s", (mode) => {
	it.each(Object.entries({ ...WATCHING, ...DROPPING, ...ANSWERING }))("T-26: %s", async (title, one) => {
		const native = await outcome("native", mode, one);
		const rebuilt = await outcome("rebuilt", mode, one);

		// Not equal because both have not run
		expect(native.log.length).toBeGreaterThan(0);
		expect(native.steps).not.toContain("skipped");
		expect(rebuilt).toEqual(expectedOfRebuilt(mode, title, native));
		// D-14: every hook that nothing reaches is told, also one without functions
		if (title === "an unused hook beside it") expect(rebuilt.warnings).toEqual(["WARN_UNUSED_HOOK"]);
	});
});

describe("T-26: which hook decides (D-14)", () => {
	const toNine = (hook: Hook) => hook.transform(() => ({ n: 9 }));
	const echo = (hook: Hook) => hook.answer(({ n }) => n);

	it.each<[Mode, string, Case, unknown[]]>([
		[
			"mock",
			"a transform() in one hook looks only, the answer of another one gets the message as it came",
			{
				steps: (s) => {
					toNine(s.on());
					echo(s.on());
				},
			},
			[201, { answer: 1 }],
		],
		[
			"mock",
			"in one chain the answer gets the changed message",
			{ steps: (s) => echo(toNine(s.on())) },
			[201, { answer: 9 }],
		],
		[
			"proxy",
			"the first transform() decides, so the backend gets the changed message",
			{
				steps: (s) => {
					toNine(s.on());
					echo(s.on());
				},
			},
			[201, { back: 9 }],
		],
	])("T-26: %s: %s", async (mode, _, one, got) => {
		const rebuilt = await outcome("rebuilt", mode, one);

		expect(rebuilt).toMatchObject({ status: "passed", got });
	});
});

describe("T-26: what emit() returns for each role", () => {
	const roles = ["resource", "server", "proxy", "client"] as const;

	/** A transform() before an answer, with a check before both that fails or not */
	async function emitted(role: (typeof roles)[number], isFailing: boolean) {
		const said = event<Item, number>("said");
		const outcomes: Array<Outcome<Item, number>> = [];
		const got: number[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			role,
			steps: (make) => ({
				say: () =>
					make.action(async ({ emit }) => {
						outcomes.push(await emit(said, { n: 1 }));
					}),
				onSaid: () => make.on(said, { methods: ({ answer: reply }) => ({ reply }) }),
			}),
		});

		const scenario = new TestScenario({ name: "s", components: [box] });
		const result = await scenario.run(
			testCase("one", (test) => {
				if (isFailing) {
					test
						.use(box)
						.onSaid()
						.assert("is another one", () => false);
				}
				test
					.use(box)
					.onSaid()
					.transform(({ n }) => {
						got.push(n);
						return { n: n + 8 };
					});
				test
					.use(box)
					.onSaid()
					.reply(({ n }) => {
						got.push(n);
						return n;
					});
				test.use(box).say();
			})
		);
		return { code: result.testCases[0].failure?.code, outcomes, got };
	}

	describe.each([
		["", false],
		[", and a check before both fails", true],
	])("a transform() before an answer%s", (_, isFailing) => {
		it.each(roles)("T-26: role %s", async (role) => {
			const { code, outcomes, got } = await emitted(role, isFailing);

			// Only in a mock server the answer of a later hook decides
			const isAnswered = role === "server";
			const told: Outcome<Item, number> = isAnswered
				? { kind: "answer", answer: 1, hasFailed: isFailing }
				: { kind: "pass", message: { n: 9 }, isTaken: true, hasFailed: isFailing };
			expect(code).toBe(isFailing ? "ERR_ASSERTION" : undefined);
			expect(outcomes).toEqual([told]);
			expect(got).toEqual(isAnswered ? [1, 1] : [1]);
		});
	});
});

describe("T-26: the start of a rebuilt proxy", () => {
	const makes = {
		native: (name: string, options: ConstructorParameters<typeof Server<HttpProtocol<Shop>>>[1]) =>
			new Server(name, options),
		rebuilt: (name: string, options: ConstructorParameters<typeof Server<HttpProtocol<Shop>>>[1]) =>
			kitServer(name, options),
	};

	/** Every component listed before the one that it needs */
	async function start(kind: Kind, proxies: 1 | 2) {
		const ports = [await getFreePort(), await getFreePort(), await getFreePort()];
		const at = (index: number) => ({ host: HOST, port: ports[index] });
		const back = new Server("back", { protocol: http(), listenAddress: at(0) });
		const middle = makes[kind]("middle", { protocol: http(), listenAddress: at(1), targetAddress: () => back.address });
		// Two proxies start at the same time when the address comes from a function, so the first one fails
		const front =
			proxies === 2
				? makes[kind]("front", { protocol: http(), listenAddress: at(2), targetAddress: () => middle.address })
				: middle;
		const api = new Client("api", { protocol: http(), targetAddress: () => front.address });
		const scenario = new TestScenario({
			name: "s",
			timeout: 600,
			components: [...new Set([api, front, middle, back])],
		});
		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				test
					.use(back)
					.onRequest("buy", BUY)
					.mockResponse((request) => ({ code: 201, body: { back: request.body?.n } }));
				test.use(api).request("buy", { ...BUY, body: { n: 1 } });
				test
					.use(api)
					.onResponse("buy")
					.assert((response) => response.body?.back === 1);
			})
		);
		// No port stays open: each one can be taken again
		for (const port of ports) await listen(createServer(), port);
		return [testCases[0].status, plain(testCases[0].error).includes('Server "middle" is not started')];
	}

	it.each([
		"native",
		"rebuilt",
	] as const)("T-26: a %s proxy listed before its backend starts after it", async (kind) => {
		expect(await start(kind, 1)).toEqual(["passed", false]);
	});

	it.each([
		"native",
		"rebuilt",
	] as const)("T-26: a start of %s proxies that fails leaves no port open", async (kind) => {
		expect(await start(kind, 2)).toEqual(["broken", true]);
	});
});

interface Numbers {
	clientMessages: { hello: Item };
	serverMessages: { hi: Item; news: Item };
}
interface MessageChain {
	transform(change: (message: Item) => Item): MessageChain;
	assert(description: string, check: (message: Item) => boolean): MessageChain;
	validate(schema: SchemaLike<Item>): MessageChain;
	/** The native AsyncClient has none */
	drop?(): void;
}
interface AnsweringChain extends MessageChain {
	transform(change: (message: Item) => Item): AnsweringChain;
	assert(description: string, check: (message: Item) => boolean): AnsweringChain;
	mockEvent(type: "hi", payload: (message: Item) => Item): void;
}
/** New hooks and waits of the component under test */
interface Sources<C> {
	on(): C;
	wait(): C;
}
type Uses<C> = { steps?: (s: Sources<C>, log: string[]) => void; late?: (s: Sources<C>, log: string[]) => void };

const changeN = (chain: MessageChain, log: string[], by = 8) =>
	chain.transform((m) => {
		log.push(`transform ${m.n}`);
		return { n: m.n + by };
	});
const seeN = (chain: MessageChain, log: string[], isGood = true) =>
	chain.assert("look", (m) => {
		log.push(`assert ${m.n}`);
		return isGood;
	});
const boomN = (chain: MessageChain) =>
	chain.transform(() => {
		throw new Error("boom");
	});
const plus20: SchemaLike<Item> = { parse: (value) => ({ n: Object(value).n + 20 }) };

const WATCHED: Record<string, Uses<MessageChain>> = {
	"transform, then assert in a second hook": {
		steps: (s, log) => {
			changeN(s.on(), log);
			seeN(s.on(), log);
		},
	},
	"two transform()": {
		steps: (s, log) => {
			changeN(s.on(), log);
			changeN(s.on(), log, 70);
		},
	},
	"validate(schema) changes nothing, then a second hook": {
		steps: (s, log) => {
			s.on().validate(plus20);
			seeN(s.on(), log);
		},
	},
	"transform in the wait, then a hook": {
		late: (s, log) => {
			changeN(s.wait(), log);
			seeN(s.on(), log);
		},
	},
	"a hook, then transform in the wait": {
		steps: (s, log) => void seeN(s.on(), log),
		late: (s, log) => void changeN(s.wait(), log),
	},
	"transform throws, then a second hook": {
		steps: (s, log) => {
			boomN(s.on());
			seeN(s.on(), log);
		},
	},
	"assert fails, then transform": {
		steps: (s, log) => {
			seeN(s.on(), log, false);
			changeN(s.on(), log);
		},
	},
	"drop(), then a second hook": {
		steps: (s, log) => {
			s.on().drop?.();
			seeN(s.on(), log);
		},
	},
	"a check of the wait fails": { late: (s, log) => void seeN(s.wait(), log, false) },
};

const answerIn = (chain: AnsweringChain, log: string[]) =>
	chain.mockEvent("hi", (m) => {
		log.push(`answer ${m.n}`);
		return m;
	});
const ANSWERED: Record<string, Uses<AnsweringChain>> = {
	"transform, then an answer": {
		steps: (s, log) => {
			changeN(s.on(), log);
			answerIn(s.on(), log);
		},
	},
	"two answers": {
		steps: (s, log) => {
			answerIn(s.on(), log);
			answerIn(s.on(), log);
		},
	},
	"assert fails, then an answer": {
		steps: (s, log) => {
			seeN(s.on(), log, false);
			answerIn(s.on(), log);
		},
	},
	"an answer in the wait": { late: (s, log) => answerIn(s.wait(), log) },
};

const tcp = () => new TcpProtocol<Numbers>();
const local = { host: HOST, port: 0 };

/** What a user sees of one test case. Which hook and line have failed is told in other words by the two */
function seenOf(result: TestResult, log: string[], got: number[]) {
	const [one] = result.testCases;
	return {
		status: one.status,
		code: one.failure?.code,
		log,
		got,
		warnings: [...one.warnings, ...(result.warnings ?? [])].map(({ code }) => code).sort(),
		steps: one.steps.map(({ status }) => status),
	};
}

type Side = "native" | "rebuilt";

async function ofServer<C extends MessageChain>(
	kind: Side,
	uses: Uses<C>,
	chainOf: (server: ReturnType<typeof serverStepsOf>, how: "on" | "wait") => C,
	answered: boolean
) {
	const log: string[] = [];
	const got: number[] = [];
	const options = { protocol: tcp(), listenAddress: local };
	const server = kind === "native" ? new AsyncServer("chat", options) : kitAsyncServer("chat", options);
	const ann = new AsyncClient("ann", { protocol: tcp(), targetAddress: () => server.address ?? local });
	const scenario = new TestScenario({ name: "s", timeout: 600, components: [server, ann] });
	const result = await scenario.run(
		testCase("one", (test) => {
			const steps = serverStepsOf(test, server);
			const sources: Sources<C> = { on: () => chainOf(steps, "on"), wait: () => chainOf(steps, "wait") };
			uses.steps?.(sources, log);
			const client = test.use(ann);
			client.connect();
			client.sendMessage("hello", { n: 1 });
			uses.late?.(sources, log);
			act(test, () => sleep(100));
			if (answered) {
				client.waitEvent("hi").assert("back", ({ n }) => {
					got.push(n);
					return true;
				});
			}
		})
	);
	return seenOf(result, log, got);
}
/** The steps that the two servers have in common */
interface ServerSteps {
	onMessage(type: "hello"): AnsweringChain;
	waitMessage(type: "hello"): AnsweringChain;
}
function serverStepsOf(
	test: TestCaseBuilder,
	server: AsyncServer<TcpProtocol<Numbers>> | ReturnType<typeof kitAsyncServer<TcpProtocol<Numbers>>>
): ServerSteps {
	return server instanceof AsyncServer ? test.use(server) : test.use(server);
}
const chainOfServer = (server: ServerSteps, how: "on" | "wait") =>
	how === "on" ? server.onMessage("hello") : server.waitMessage("hello");

describe("T-26: several hooks for one message, AsyncServer", () => {
	it.each(Object.entries(WATCHED))("T-26: %s", async (_, uses) => {
		const native = await ofServer("native", uses, chainOfServer, false);

		expect(await ofServer("rebuilt", uses, chainOfServer, false)).toEqual(native);
	});

	it.each(Object.entries(ANSWERED))("T-26: %s", async (_, uses) => {
		const native = await ofServer("native", uses, chainOfServer, true);

		expect(await ofServer("rebuilt", uses, chainOfServer, true)).toEqual(native);
	});
});

/** The steps that the two clients have in common */
interface ClientSteps {
	connect(): void;
	onEvent(type: "news"): MessageChain;
	waitEvent(type: "news"): MessageChain;
}

async function ofClient(kind: Side, uses: Uses<MessageChain>) {
	const log: string[] = [];
	const server = new AsyncServer("chat", { protocol: tcp(), listenAddress: local });
	const options = { protocol: tcp(), targetAddress: () => server.address ?? local };
	const ann = kind === "native" ? new AsyncClient("ann", options) : kitAsyncClient("ann", options);
	const scenario = new TestScenario({ name: "s", timeout: 600, components: [server, ann] });
	const result = await scenario.run(
		testCase("one", (test) => {
			const client: ClientSteps = ann instanceof AsyncClient ? test.use(ann) : test.use(ann);
			const sources: Sources<MessageChain> = {
				on: () => client.onEvent("news"),
				wait: () => client.waitEvent("news"),
			};
			uses.steps?.(sources, log);
			client.connect();
			test.use(server).waitConnection("ann");
			test.use(server).sendEvent("ann", "news", { n: 1 });
			uses.late?.(sources, log);
			act(test, () => sleep(100));
		})
	);
	return seenOf(result, log, []);
}

/** The native AsyncClient and Subscriber run the functions of a wait after those of the hooks, a module as declared */
const inDeclaredOrder = <S extends { log: string[] }>(title: string, native: S): S =>
	title === "transform in the wait, then a hook" ? { ...native, log: ["transform 1", "assert 1"] } : native;

describe("T-26: several hooks for one message, AsyncClient", () => {
	const cases = Object.entries(WATCHED).filter(([title]) => !title.startsWith("drop()"));

	it.each(cases)("T-26: %s", async (title, uses) => {
		const native = await ofClient("native", uses);

		expect(await ofClient("rebuilt", uses)).toEqual(inDeclaredOrder(title, native));
	});
});

interface Orders {
	orders: Item;
}

/** An envelope of the queue around the message */
interface Envelope {
	payload: Item;
}
interface EnvelopeChain {
	transform(change: (message: Envelope) => Envelope): EnvelopeChain;
	assert(description: string, check: (message: Envelope) => boolean): EnvelopeChain;
	validate(schema: SchemaLike<Envelope>): EnvelopeChain;
	drop(): void;
}
/** The native Subscriber gives the message of the queue, the rebuilt one its payload */
const inPayload = (chain: EnvelopeChain): MessageChain => ({
	transform: (change) => inPayload(chain.transform((m) => ({ ...m, payload: change(m.payload) }))),
	assert: (description, check) => inPayload(chain.assert(description, (m) => check(m.payload))),
	validate: (schema) =>
		inPayload(chain.validate({ parse: (m: Envelope) => ({ ...m, payload: schema.parse?.(m.payload) ?? m.payload }) })),
	drop: () => chain.drop(),
});

async function ofSubscriber(kind: Side, uses: Uses<MessageChain>) {
	const log: string[] = [];
	const broker = createInMemoryBroker();
	const out = new Publisher<Orders>("out", { adapter: createFakeMQAdapter(broker) });
	const adapter = createFakeMQAdapter(broker);
	const native = new Subscriber<Orders>("in", { adapter });
	const rebuilt = kitSubscriber<Orders>("in", adapter);
	const into = kind === "native" ? native : rebuilt;
	const scenario = new TestScenario({ name: "s", timeout: 600, components: [out, into] });
	const result = await scenario.run(
		testCase("one", (test) => {
			const sources: Sources<MessageChain> =
				kind === "native"
					? {
							on: () => inPayload(test.use(native).onMessage("orders")),
							wait: () => inPayload(test.use(native).waitMessage("orders")),
						}
					: {
							on: () => test.use(rebuilt).onMessage("orders"),
							wait: () => test.use(rebuilt).waitMessage("orders"),
						};
			uses.steps?.(sources, log);
			test.use(out).publish("orders", { n: 1 });
			uses.late?.(sources, log);
			act(test, () => sleep(100));
		})
	);
	return seenOf(result, log, []);
}

describe("T-26: several hooks for one message, Subscriber", () => {
	it.each(Object.entries(WATCHED))("T-26: %s", async (title, uses) => {
		const native = await ofSubscriber("native", uses);

		expect(await ofSubscriber("rebuilt", uses)).toEqual(inDeclaredOrder(title, native));
	});
});

interface ConnectionSteps {
	onConnection(linkId: string, options?: { matcher?: () => boolean }): void;
	waitConnection(linkId: string): { assert(description: string, check: () => boolean): unknown };
}

const CONNECTIONS: Array<[string, (server: ConnectionSteps, log: string[]) => void]> = [
	["no hook", () => {}],
	["a hook", (server) => server.onConnection("a")],
	["a hook whose matcher refuses it", (server) => server.onConnection("a", { matcher: () => false })],
	["a wait", (server) => void server.waitConnection("a")],
	[
		"a wait whose check fails",
		(server, log) =>
			void server.waitConnection("a").assert("is not wanted", () => {
				log.push("assert");
				return false;
			}),
	],
];

async function connecting(kind: Side, body: (server: ConnectionSteps, log: string[]) => void) {
	const log: string[] = [];
	const options = { protocol: tcp(), listenAddress: local };
	const server = kind === "native" ? new AsyncServer("chat", options) : kitAsyncServer("chat", options);
	const ann = new AsyncClient("ann", { protocol: tcp(), targetAddress: () => server.address ?? local });
	const scenario = new TestScenario({ name: "s", timeout: 600, components: [server, ann] });
	const result = await scenario.run(
		testCase("one", (test) => {
			const steps: ConnectionSteps = server instanceof AsyncServer ? test.use(server) : test.use(server);
			body(steps, log);
			test.use(ann).connect();
			test.use(ann).sendMessage("hello", { n: 1 });
			act(test, () => sleep(100));
		})
	);
	return seenOf(result, log, []);
}

describe("T-26: a connection with and without a hook", () => {
	it.each(CONNECTIONS)("T-26: %s", async (title, body) => {
		const native = await connecting("native", body);
		// A connection is no message, so nobody misses it. The hook that got none is told instead
		const warnings =
			title === "a hook whose matcher refuses it" ? ["WARN_UNEXPECTED_MESSAGE", "WARN_UNUSED_HOOK"] : native.warnings;

		expect(await connecting("rebuilt", body)).toEqual({ ...native, warnings });
	});
});
