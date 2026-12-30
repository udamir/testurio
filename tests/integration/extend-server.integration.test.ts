/**
 * `Server` rebuilt with testurio/extend behaves as the native one: the same test gives the same result, the same
 * texts and the same names of steps, as a mock and as a proxy.
 */

import { stripVTControlCharacters } from "node:util";
import {
	Client,
	HttpProtocol,
	type HttpResponse,
	Server,
	type TestCaseBuilder,
	type TestCaseResult,
	TestScenario,
	testCase,
} from "testurio";
import { describe, expect, it } from "vitest";
import { kitServer } from "../kit/server";

interface Shop {
	buy: { request: { method: "POST"; path: "/buy"; body: { n?: number } }; response: HttpResponse<{ n?: number }> };
	sell: { request: { method: "POST"; path: "/sell"; body: { n?: number } }; response: HttpResponse<{ n?: number }> };
}
const BUY = { method: "POST", path: "/buy" } as const;
const SELL = { method: "POST", path: "/sell" } as const;
const listenAddress = { host: "127.0.0.1", port: 0 };
const http = () => new HttpProtocol<Shop>();

type Request = Shop["buy"]["request"];
type Response = Shop["buy"]["response"];

/** The steps that the cases use, of both servers */
interface Chain {
	assert(description: string, check: (request: Request) => boolean): Chain;
	transform(change: (request: Request) => Request): Chain;
	drop(): void;
	mockResponse(answer: (request: Request) => Response): void;
}
interface Wait extends Chain {
	timeout(ms: number): Wait;
}
interface ResponseChain {
	assert(description: string, check: (response: Response) => boolean): ResponseChain;
	transform(change: (response: Response) => Response): ResponseChain;
	drop(): void;
}
interface Shopping {
	onRequest(operation: "buy", route: typeof BUY): Chain;
	waitRequest(operation: "buy", route: typeof BUY): Wait;
	onResponse(operation: "buy", route: typeof BUY): ResponseChain;
}

type Kind = "native" | "rebuilt";
type Mode = "mock" | "proxy";

const apiSteps = (test: TestCaseBuilder, api: Client<HttpProtocol<Shop>>) => test.use(api);
type Api = ReturnType<typeof apiSteps>;
type Case = (api: Api, shop: Shopping) => void;

const send = (api: Api, operation: "buy" | "sell", n?: number) =>
	operation === "buy" ? api.request("buy", { ...BUY, body: { n } }) : api.request("sell", { ...SELL, body: { n } });

/** Text of a result without what differs from run to run: ports, colours and dates */
const plain = (text = "") =>
	stripVTControlCharacters(text)
		.replace(/(localhost|\[::1\]|127\.0\.0\.1):\d+/g, "HOST")
		.replace(/(date\\?": \\?")[^"\\]+/g, "$1DATE");

/** What a user sees of a test case */
function seen({ status, failure, error, warnings, steps }: TestCaseResult, mode: Mode) {
	return {
		status,
		code: failure?.code,
		step: failure?.step,
		error: plain(error),
		warnings: warnings.map(({ code, message }) => `${code} ${plain(message)}`),
		// The names of the steps in messages are made of the type and the operation
		steps: steps.map((step) => {
			// What a mock records is the same. What a proxy records is not named by the design
			const records = mode === "mock" ? Object.keys(step.metadata ?? {}).join() : "";
			return `${step.type} ${step.status} ${records}`;
		}),
	};
}

async function run(kind: Kind, mode: Mode, body: Case) {
	// As a proxy the server has a backend, which answers "buy" with the body that it gets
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
	const scenario = new TestScenario({
		name: "s",
		components: mode === "proxy" ? [back, shop, api] : [shop, api],
	});
	if (mode === "proxy") {
		scenario.init((test) => {
			test
				.use(back)
				.onRequest("buy", BUY)
				.mockResponse(({ body: sent }) => ({ code: 201, body: sent }));
		});
	}
	const result = await scenario.run(
		testCase("one", (test) => body(apiSteps(test, api), kind === "native" ? test.use(native) : test.use(rebuilt)))
	);
	return seen(result.testCases[0], mode);
}

type Seen = ReturnType<typeof seen>;

/** D-43: the case fails in a hook. The native Server gives the line only, the rebuilt one says which hook it is too */
const FAILING_HOOKS: Record<string, { hook: "onRequest" | "onResponse"; isFirstError: boolean }> = {
	"a failed check in a hook": { hook: "onRequest", isFirstError: true },
	// The step of the client fails first
	"the mock throws": { hook: "onRequest", isFirstError: false },
	"a failed check of a response": { hook: "onResponse", isFirstError: true },
};

/** Text that the native component has, in another way. It has to be there, so the difference stays a named one */
function changed(text: string, from: string, to: string): string {
	expect(text).toContain(from);
	return text.replace(from, to);
}

/** What the rebuilt Server has in another way: D-11, D-12 and D-43 */
function expectedOfRebuilt(name: string, mode: Mode, native: Seen): Seen {
	const expected = {
		...native,
		// D-12: a hook and a wait record "message", whatever the kind of the event is called
		steps: native.steps.map((step) =>
			/^(on|wait)Request /.test(step) ? step.replace(/([ ,])request(?=,|$)/, "$1message") : step
		),
	};
	const failing = FAILING_HOOKS[name];
	if (failing) {
		// The hook is the first of three steps. The native Server has the line only: no step
		const at = 'At: test case "one", ';
		if (failing.isFirstError) expected.step = 1;
		expected.error = changed(
			native.error,
			`${at}tests/`,
			`${at}step 1/3 ${failing.hook}("buy"), Server "shop", tests/`
		);
	}
	// D-11: what arrived is told with its kind
	if (name === "nothing arrives" && mode === "mock") {
		expected.error = changed(native.error, 'instead: "POST /sell" (1)', 'instead: request "POST /sell" (1)');
	}
	if (name === "nothing arrives" && mode === "proxy") {
		expected.error = changed(
			native.error,
			'instead: "POST /sell" (1), "response to POST /sell" (1)',
			'instead: request "POST /sell" (1), response "POST /sell" (1)'
		);
	}
	return expected;
}

/** The nine cases of the design, with what they give with the native component as a mock and as a proxy */
const CASES: Record<string, Case> = {
	"a failed check of a wait": (api, shop) => {
		send(api, "buy", 1);
		shop
			.waitRequest("buy", BUY)
			.assert("is two", (request) => request.body?.n === 2)
			.mockResponse(() => ({ code: 201, body: {} }));
	},
	"a failed check in a hook": (api, shop) => {
		shop
			.onRequest("buy", BUY)
			.assert("is two", (request) => request.body?.n === 2)
			.mockResponse(() => ({ code: 201, body: {} }));
		send(api, "buy", 1);
		api.onResponse("buy");
	},
	"nothing arrives": (api, shop) => {
		send(api, "sell");
		shop
			.waitRequest("buy", BUY)
			.timeout(200)
			.mockResponse(() => ({ code: 201 }));
	},
	"nothing at all": (_api, shop) => {
		shop
			.waitRequest("buy", BUY)
			.timeout(100)
			.mockResponse(() => ({ code: 201 }));
	},
	"the wrong order": (api, shop) => {
		shop
			.waitRequest("buy", BUY)
			.timeout(100)
			.mockResponse(() => ({ code: 201 }));
		send(api, "buy", 1);
	},
	"the mock throws": (api, shop) => {
		shop.onRequest("buy", BUY).mockResponse(() => {
			throw new Error("boom");
		});
		send(api, "buy");
		api.onResponse("buy").assert("ok", (response) => response.code === 201);
	},
	"an unused hook": (_api, shop) => {
		shop.onRequest("buy", BUY).mockResponse(() => ({ code: 201 }));
	},
	"a step after the answer": (_api, shop) => {
		// What TypeScript refuses, a test in JavaScript can write
		const hook = shop.onRequest("buy", BUY);
		hook.mockResponse(() => ({ code: 201 }));
		hook.assert("too late", () => true);
	},
	"a test that passes": (api, shop) => {
		send(api, "buy", 1);
		shop.waitRequest("buy", BUY).mockResponse((request) => ({ code: 201, body: request.body }));
		api.onResponse("buy").assert("one", (response) => response.body?.n === 1);
	},
};

const EXPECTED: Record<string, [status: string, code?: string]> = {
	"a failed check of a wait": ["failed", "ERR_ASSERTION"],
	"a failed check in a hook": ["failed", "ERR_ASSERTION"],
	"nothing arrives": ["broken", "ERR_WAIT_TIMEOUT"],
	"nothing at all": ["broken", "ERR_WAIT_TIMEOUT"],
	"the wrong order": ["broken", "ERR_WAIT_TIMEOUT"],
	"the mock throws": ["failed", "ERR_ASSERTION"],
	"an unused hook": ["passed"],
	"a step after the answer": ["broken", "ERR_HANDLER_AFTER_ANSWER"],
	"a test that passes": ["passed"],
};

/** What only the proxy has: the response of the backend */
const PROXY_CASES: Record<string, Case> = {
	"a changed response": (api, shop) => {
		shop.onResponse("buy", BUY).transform((response) => ({ ...response, body: { n: 7 } }));
		send(api, "buy", 1);
		api.onResponse("buy").assert("seven", (response) => response.body?.n === 7);
	},
	"a changed request": (api, shop) => {
		shop.onRequest("buy", BUY).transform((request) => ({ ...request, body: { n: 5 } }));
		send(api, "buy", 1);
		api.onResponse("buy").assert("five", (response) => response.body?.n === 5);
	},
	"a failed check of a response": (api, shop) => {
		shop.onResponse("buy", BUY).assert("is two", (response) => response.body?.n === 2);
		send(api, "buy", 1);
		api.onResponse("buy");
	},
};

describe("T-01: the rebuilt Server and the native one", () => {
	describe.each<Mode>(["mock", "proxy"])("as a %s", (mode) => {
		it.each(Object.entries(CASES))("T-01: %s", async (name, body) => {
			const native = await run("native", mode, body);
			const rebuilt = await run("rebuilt", mode, body);
			const [status, code] = EXPECTED[name];

			const expected = expectedOfRebuilt(name, mode, native);

			// The text of the warning about a request that no hook of a mock has taken
			if (mode === "mock" && name === "nothing arrives") {
				const start = 'WARN_UNEXPECTED_MESSAGE Server "shop": 1 unexpected request "POST /sell"';
				expect(native.warnings).toEqual([
					`${start}, answered with 404.\n  Nearest hook: waitRequest("buy") for POST /buy`,
				]);
				expect(rebuilt.warnings).toEqual([`${start}.\n  Nearest hook: waitRequest("buy"), which did not accept it`]);
				expect({ ...rebuilt, warnings: [] }).toEqual({ ...expected, warnings: [] });
			} else {
				expect(rebuilt).toEqual(expected);
			}

			expect([rebuilt.status, rebuilt.code]).toEqual([status, code]);
			// R-03: the line is that of the test. A step after the answer breaks the test case while its steps are
			// made, and the native component has no line there
			if (status !== "passed" && name !== "a step after the answer") {
				expect(rebuilt.error).toMatch(/extend-server\.integration\.test\.ts:\d+:\d+/);
			}
		});
	});

	it.each(Object.entries(PROXY_CASES))("T-01: as a proxy, %s", async (name, body) => {
		const native = await run("native", "proxy", body);
		const rebuilt = await run("rebuilt", "proxy", body);

		expect(rebuilt).toEqual(expectedOfRebuilt(name, "proxy", native));
		expect(rebuilt.status).toBe(name === "a failed check of a response" ? "failed" : "passed");
	});
});
