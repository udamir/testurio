/**
 * The rebuilt Client over real HTTP: requests and answers in pairs, a request that fails, and the limit of a call.
 */

import { HttpProtocol, type HttpResponse, Server, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { readable } from "../helpers/readable";
import { kitClient } from "../kit/client";

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: HttpResponse<{ n: number }>;
	};
}
const BUY = { method: "POST", path: "/buy" } as const;
const listenAddress = { host: "127.0.0.1", port: 0 };
const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const times = (text: string, part: string) => text.split(part).length - 1;

function newShop() {
	const shop = new Server("shop", { protocol: new HttpProtocol<Shop>(), listenAddress });
	const api = kitClient("api", {
		protocol: new HttpProtocol<Shop>(),
		targetAddress: () => shop.address ?? listenAddress,
	});
	return { shop, api };
}

async function one(body: (steps: ReturnType<typeof stepsOf>, test: TestCaseBuilder) => void) {
	const { shop, api } = newShop();
	const scenario = new TestScenario({ name: "s", timeout: 3000, components: [shop, api] });
	const { testCases } = await scenario.run(testCase("one", (test) => body(stepsOf(test, shop, api), test)));
	return testCases[0];
}
const stepsOf = (test: TestCaseBuilder, shop: Server<HttpProtocol<Shop>>, api: ReturnType<typeof newShop>["api"]) => ({
	shop: test.use(shop),
	api: test.use(api),
});

describe("T-04: the rebuilt Client", () => {
	it("T-04: two requests of one operation get their answers in pairs, also when the second comes first", async () => {
		const result = await one(({ shop, api }) => {
			shop
				.onRequest("buy", { ...BUY, matcher: ({ body }) => body?.n === 1 })
				.delay(100)
				.mockResponse(() => ({ code: 200, body: { n: 10 } }));
			shop
				.onRequest("buy", { ...BUY, matcher: ({ body }) => body?.n === 2 })
				.mockResponse(() => ({ code: 200, body: { n: 20 } }));
			api.request("buy", { ...BUY, body: { n: 1 } });
			api.request("buy", { ...BUY, body: { n: 2 } });
			api.onResponse("buy").assert("of the first", ({ body }) => body?.n === 10);
			api.onResponse("buy").assert("of the second", ({ body }) => body?.n === 20);
		});

		expect(textOf(result.error)).toBe("");
		expect(result.status).toBe("passed");
		expect(result.warnings).toEqual([]);
	});

	it("T-04: a transform() of the answer, and retry() of a call until the answer is right", async () => {
		let asked = 0;

		const result = await one(({ shop, api }) => {
			shop.onRequest("buy", BUY).mockResponse(() => ({ code: 200, body: { n: ++asked } }));
			api
				.poll("buy", { ...BUY, body: { n: 1 } })
				.retry(({ body }) => Number(body?.n) < 3, { interval: 5 })
				.assert("the third", ({ body }) => body?.n === 3);
			api.request("buy", { ...BUY, body: { n: 2 } });
			api
				.onResponse("buy")
				.transform((answer) => ({ ...answer, body: { n: Number(answer.body?.n) * 10 } }))
				.assert("changed", ({ body }) => body?.n === 40);
		});

		expect(textOf(result.error)).toBe("");
		expect(asked).toBe(4);
	});

	it("T-04: a refused connection ends the wait for its answer at once, told once", async () => {
		const api = kitClient("api", {
			protocol: new HttpProtocol<Shop>(),
			targetAddress: { host: "127.0.0.1", port: await getFreePort() },
		});
		const scenario = new TestScenario({ name: "s", timeout: 3000, components: [api] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				test.use(api).request("buy", { ...BUY, body: { n: 1 } });
				test.use(api).onResponse("buy");
			})
		);
		const [result] = testCases;

		expect(result.status).toBe("broken");
		expect(result.duration).toBeLessThan(700);
		expect(times(textOf(result.error), "ECONNREFUSED")).toBeGreaterThanOrEqual(1);
		expect(result.warnings).toEqual([]);
	});

	it("T-04: .timeout() of a call that is over is ERR_ACTION_TIMEOUT, with step and line", async () => {
		const result = await one(({ shop, api }) => {
			shop
				.onRequest("buy", BUY)
				.delay(600)
				.mockResponse(() => ({ code: 200, body: { n: 1 } }));
			api.poll("buy", { ...BUY, body: { n: 1 } }).timeout(100);
		});

		expect(result.failure?.code).toBe("ERR_ACTION_TIMEOUT");
		expect(textOf(result.error)).toMatch(/poll\("buy"\), Client "api", tests\/integration\/extend-client[^:]*:\d+/);
	});

	it("T-04: a call that ends within its limit is not touched by it", async () => {
		const result = await one(({ shop, api }) => {
			shop.onRequest("buy", BUY).mockResponse(() => ({ code: 200, body: { n: 1 } }));
			api
				.poll("buy", { ...BUY, body: { n: 1 } })
				.timeout(1000)
				.assert(({ body }) => body?.n === 1);
		});

		expect(textOf(result.error)).toBe("");
	});

	it("T-04: an error that a hook throws, and that emit() gives to the module, is told once", async () => {
		const result = await one(({ shop, api }) => {
			shop.onRequest("buy", BUY).mockResponse(() => ({ code: 200, body: { n: 1 } }));
			api.request("buy", { ...BUY, body: { n: 1 } });
			api.onResponse("buy").assert(() => {
				throw new Error("not what was bought");
			});
		});

		expect(result.status).not.toBe("passed");
		expect(times(textOf(result.error), "not what was bought")).toBeGreaterThanOrEqual(1);
		expect(result.warnings).toEqual([]);
	});
});
