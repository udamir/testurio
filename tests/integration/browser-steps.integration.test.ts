/**
 * T-02 to T-05: what the steps of a page do and how they are named.
 */

import { definePage } from "@testurio/browser";
import type { testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	charge,
	checkout,
	createOrder,
	newBrowser,
	newGateway,
	newPayment,
	type Site,
	startShop,
} from "../helpers/browser-site";
import { runCase } from "../helpers/run-case";

let shop: Site;
const payment = newPayment();
const gateway = newGateway(() => shop.port);
const browser = newBrowser(() => gateway.address);
const components = [payment, gateway, browser];

beforeAll(async () => {
	shop = await startShop({ paymentPort: () => payment.address.port });
});
afterAll(() => shop.stop());

type Build = Parameters<typeof testCase>[1];

async function stepsOf(build: Build): Promise<string[]> {
	const { error, steps } = await runCase(components, build);
	expect(error).toBeUndefined();
	return steps.map(({ type, description }) => `${type} ${description}`);
}

describe("T-02: a chain and single lines", () => {
	it("are the same steps", async () => {
		const chained = await stepsOf((t) => {
			t.use(browser)
				.page(checkout)
				.open()
				.fill("amount", "10")
				.click("pay", { trial: true })
				.expect("removed")
				.toHaveText("no", { timeout: 1000 })
				.expect("missing")
				.not.toBeVisible()
				.expect()
				.toHaveURL("/");
		});
		const single = await stepsOf((t) => {
			const ui = t.use(browser).page(checkout);
			ui.open();
			ui.fill("amount", "10");
			ui.click("pay", { trial: true });
			ui.expect("removed").toHaveText("no", { timeout: 1000 });
			ui.expect("missing").not.toBeVisible();
			ui.expect().toHaveURL("/");
		});
		expect(chained).toEqual(single);
		expect(chained).toEqual([
			"browser open /",
			"browser fill amount",
			"browser click pay",
			'browser expect removed toHaveText "no"',
			"browser expect missing not toBeVisible",
			'browser expect page toHaveURL "/"',
		]);
	});

	it("go on after the steps of other components", async () => {
		const steps = await stepsOf((t) => {
			const ui = t.use(browser).page(checkout);
			ui.open().fill("amount", "10").click("pay");
			t.use(gateway)
				.waitRequest("createOrder", createOrder)
				.assert("the amount", (request) => request.body.amount === 10);
			t.use(payment)
				.waitRequest("charge", charge)
				.mockResponse(() => ({ code: 200, body: { paymentId: "P-1" } }));
			ui.expect("status").toHaveText("Paid P-1").expect().toHaveURL("/orders/P-1").expect().toHaveTitle(/Shop/);
		});
		expect(steps).toHaveLength(8);
		expect(steps.slice(5)).toEqual([
			'browser expect status toHaveText "Paid P-1"',
			'browser expect page toHaveURL "/orders/P-1"',
			"browser expect page toHaveTitle /Shop/",
		]);
	});
});

describe("T-03: parameters and late values", () => {
	const order = definePage({
		path: (id: string) => `/orders/${id}`,
		elements: { status: (page) => page.locator("#status") },
	});
	const list = definePage({ elements: { row: (page, id: string) => page.getByTestId(`row-${id}`) } });

	it("a function is called when the step runs", async () => {
		let id = "too early";
		const steps = await stepsOf((t) => {
			const ui = t.use(browser);
			ui.page(checkout)
				.open()
				.getAttribute(["row", "P-0"], "data-testid")
				.assert("is there", (text) => {
					id = text?.slice(4) ?? "";
				})
				.fill("amount", () => id)
				.expect("amount")
				.toHaveValue(() => id);
			ui.page(list)
				.expect(["row", () => id])
				.toHaveText("old");
			ui.page(order)
				.open(() => id)
				.expect()
				.toHaveURL(() => `/orders/${id}`);
		});
		expect(id).toBe("P-0");
		expect(steps).toEqual([
			"browser open /",
			'browser getAttribute row("P-0")',
			"browser fill amount",
			"browser expect amount toHaveValue ...",
			'browser expect row(...) toHaveText "old"',
			"browser open ...",
			"browser expect page toHaveURL ...",
		]);
	});

	it("a part of a page has no open()", async () => {
		const { error } = await runCase(components, (t) => {
			// @ts-expect-error it has no path
			t.use(browser).page(list).open();
		});
		expect(error).toContain("element");
	});
});

describe("T-04: reading", () => {
	it("reads again while the function returns true, as one step", async () => {
		const read: string[] = [];
		const steps = await stepsOf((t) => {
			t.use(browser)
				.page(checkout)
				.open()
				.innerText("count")
				.retry((text) => read.push(text) < 2 || Number(text) < 5, { timeout: 2000, interval: 30 })
				.assert("five", (text) => Number(text) >= 5)
				.assert((text) => text.length > 0)
				.click("remove", { trial: true });
		});
		expect(steps).toHaveLength(3);
		expect(read.length).toBeGreaterThan(1);
	});

	it("a wrong value is a failed test", async () => {
		const { status, error } = await runCase(components, (t) => {
			t.use(browser)
				.page(checkout)
				.open()
				.innerText("removed")
				.assert("is yes", (text) => text === "yes");
		});
		expect(status).toBe("failed");
		expect(error).toContain("Assertion failed: is yes");
		expect(error).toContain('browser "innerText removed"');
	});
});

describe("T-05: mistakes", () => {
	it("expect() without a matcher is a broken step", async () => {
		const { status, failure, error } = await runCase(components, (t) => {
			t.use(browser).page(checkout).open().expect("status");
		});
		expect([status, failure?.code, failure?.step]).toEqual(["broken", "ERR_NO_MATCHER", 2]);
		expect(error).toContain('The check "expect status" checks nothing');
		expect(error).toContain(".toBeVisible()");
	});

	it.each(["isVisible", "evaluate", "screenshot", "dragTo"])("%s() is no step", async (method) => {
		const { failure, error } = await runCase(components, (t) => {
			Reflect.get(t.use(browser).page(checkout), method)("status");
		});
		expect(failure?.code, error).toBe("ERR_INVALID_ARGUMENT");
		expect(error).toContain(method);
		expect(error).toContain('Fix: t.use(browser).run("..."');
	});

	it("an unknown method, element, matcher", async () => {
		const failureOf = async (build: Build) => {
			const { failure, error } = await runCase(components, build);
			return `${failure?.code} ${error}`;
		};
		const method = await failureOf((t) => Reflect.get(t.use(browser).page(checkout).open(), "clik")("pay"));
		expect(method).toMatch(/^ERR_INVALID_ARGUMENT[\s\S]*"clik"[\s\S]*Fix:/);
		const element = await failureOf((t) => {
			// @ts-expect-error no such element
			t.use(browser).page(checkout).click("pya");
		});
		expect(element).toMatch(/^ERR_INVALID_ARGUMENT[\s\S]*one of amount, pay[\s\S]*"pya"/);
		const matcher = await failureOf((t) => {
			Reflect.get(t.use(browser).page(checkout).expect("pay"), "toHaveScreenshot")();
		});
		expect(matcher).toMatch(/^ERR_INVALID_ARGUMENT[\s\S]*"toHaveScreenshot"/);
		const name = await failureOf((t) => {
			Reflect.get(t.use(browser).page(checkout).open().expect("pay"), "toHaveTxt")();
		});
		expect(name).toMatch(
			/^ERR_INVALID_ARGUMENT expect\(\) of Browser "ui": argument "matcher" must be a matcher of Playwright's expect\(\)/
		);
		expect(name).toContain('"toHaveTxt"');
	});

	it.each([
		"toString",
		"valueOf",
		"toLocaleString",
		"hasOwnProperty",
	])("%s() of every object is no matcher", async (name) => {
		for (const isNot of [false, true]) {
			const { failure, error } = await runCase(components, (t) => {
				const checks = t.use(browser).page(checkout).open().expect("status");
				Reflect.get(isNot ? checks.not : checks, name)();
			});
			expect(failure?.code, error).toBe("ERR_INVALID_ARGUMENT");
			expect(error).toContain(`"${name}"`);
		}
	});
});

describe("run()", () => {
	it("has the page, and its result has a type", async () => {
		let origin = "";
		const steps = await stepsOf((t) => {
			t.use(browser).page(checkout).open();
			t.use(browser)
				.run("title", async ({ page, context, expect: check, signal }) => {
					origin = `${context.pages().length} ${signal.aborted}`;
					await check(page.locator("#removed")).toHaveText("no");
					return page.title();
				})
				.assert("Shop", (title) => title.toUpperCase() === "SHOP");
		});
		expect(steps[1]).toBe("run title");
		expect(origin).toBe("1 false");
	});

	it("needs a function", async () => {
		const { failure } = await runCase(components, (t) => {
			const steps = t.use(browser);
			Reflect.apply(steps.run, steps, ["nothing"]);
		});
		expect(failure?.code).toBe("ERR_INVALID_ARGUMENT");
	});
});
