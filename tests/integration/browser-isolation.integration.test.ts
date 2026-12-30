/**
 * T-14, T-15, T-16 and T-31: what test cases share in the browser, and what not.
 */

import { definePage } from "@testurio/browser";
import { TestScenario, testCase } from "testurio";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	charge,
	checkout,
	createOrder,
	login,
	newBrowser,
	newGateway,
	newPayment,
	poll,
	type Site,
	startShop,
	startSite,
} from "../helpers/browser-site";
import { runCases } from "../helpers/run-case";

let shop: Site;
let site: Site;
const payment = newPayment();

beforeAll(async () => {
	shop = await startShop({ paymentPort: () => payment.address.port });
	site = await startSite({
		"/": "<p id=p>x</p>",
		"/board": `<h1>board</h1><script>localStorage.setItem("theme", "dark"); document.cookie = "sid=anna";
			setInterval(() => fetch("/api/poll"), 30)</script>`,
	});
});
afterAll(() => Promise.all([shop.stop(), site.stop()]));
beforeEach(() => {
	site.seen.length = 0;
});

const board = definePage({ path: "/board", elements: { title: (page) => page.locator("h1") } });
const plain = definePage({ path: "/", elements: { text: (page) => page.locator("#p") } });

describe("T-14: a test case starts from init()", () => {
	it("and not from the one before it, also in a second try", async () => {
		const browser = newBrowser(() => shop);
		let tries = 0;
		const users: string[] = [];
		const read = testCase("reads", (t) => {
			const ui = t.use(browser);
			ui.page(checkout)
				.open()
				.innerText("user")
				.assert((text) => {
					users.push(text);
				});
			ui.run("change it", async ({ page }) => {
				await page.evaluate('localStorage.setItem("theme", "changed"); document.cookie = "sid=changed"');
				if (++tries === 1) throw new Error("once");
			});
		});
		const session = new TestScenario({ name: "login", components: [browser] })
			.init((t) => {
				t.use(browser)
					.page(login)
					.open()
					.fill("user", "anna")
					.fill("password", "pa55-word")
					.click("signIn")
					.expect()
					.toHaveURL("/");
			})
			.session();
		expect(await session.start()).toBeUndefined();
		const again = testCase("reads again", (t) => {
			t.use(browser).page(checkout).open().expect("user").toHaveText("anna dark");
		});
		const statuses: string[] = [];
		for (const test of [read, read, again]) statuses.push((await session.runTestCase(test)).status);
		await session.stop();
		expect(statuses).toEqual(["broken", "passed", "passed"]);
		expect(users).toEqual(["anna dark", "anna dark"]);
	});

	it("without a browser step nothing opens", async () => {
		const browser = newBrowser(() => {
			throw new Error("nobody asks");
		});
		const result = await runCases([browser], { "does nothing": () => {} });
		expect(result.error).toBeUndefined();
	});
});

describe("T-31: the page of init()", () => {
	it("is gone before the first test case, and its login is there for stop()", async () => {
		const gateway = newGateway(() => site.port);
		const browser = newBrowser(() => gateway.address);
		let user: string | null = "";
		const scenario = new TestScenario({ name: "board", components: [gateway, browser], timeout: 5000 })
			.init((t) => {
				t.use(browser).page(board).open().expect("title").toHaveText("board");
				t.use(browser).run("let it poll", ({ page }) => page.waitForTimeout(200));
			})
			.stop((t) => {
				t.use(browser).page(plain).open();
				t.use(browser)
					.run("read", ({ page }) => page.evaluate(() => localStorage.getItem("theme")))
					.assert((theme) => {
						user = theme;
					});
			});
		const { testCases } = await scenario.run(
			testCase("no browser step", (t) => {
				t.use(gateway).waitRequest("poll", poll).timeout(400);
			})
		);
		expect(site.seen.filter(({ url }) => url === "/api/poll").length).toBeGreaterThan(0);
		expect(testCases[0].failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(user).toBe("dark");
	});

	it("two scenarios at once cannot share a kept browser", async () => {
		const browser = newBrowser(() => site, { lifetime: "file" });
		try {
			const run = () =>
				runCases([browser], {
					opens: (t) => {
						t.use(browser).page(plain).open();
						t.use(browser).run("wait", ({ page }) => page.waitForTimeout(300));
					},
				}).then(
					({ testCases, error }) => testCases[0]?.failure?.code ?? error ?? "passed",
					(error) => error.code
				);
			const outcomes = await Promise.all([run(), run()]);
			expect(outcomes.sort()).toEqual(["ERR_COMPONENT_IN_USE", "passed"]);
		} finally {
			await browser.stop();
		}
	});
});

describe("T-15: test cases at the same time", () => {
	const amounts = [1, 2, 3, 4, 5];

	it("find their requests by the cookie", async () => {
		const gateway = newGateway(() => shop.port);
		const browser = newBrowser(() => gateway.address);
		const scenario = new TestScenario({ name: "one proxy", components: [payment, gateway, browser] }).init((t) => {
			t.use(payment)
				.onRequest("charge", charge)
				.mockResponse(({ body }) => ({ code: 200, body: { paymentId: `P-${body.amount}` } }));
		});
		const cases = amounts.map((amount) =>
			testCase(`pays ${amount}`, (t) => {
				const ui = t.use(browser);
				ui.page(checkout).open().fill("amount", String(amount)).click("pay");
				t.use(gateway)
					.waitRequest("createOrder", { ...createOrder, matcher: ui.sent })
					.assert("its own amount", ({ body }) => body.amount === amount);
				ui.page(checkout).expect("status").toHaveText(`Paid P-${amount}`);
			})
		);
		const { testCases } = await scenario.run(...cases);
		expect(testCases.map(({ error }) => error)).toEqual(amounts.map(() => undefined));
	});

	it("or have their own proxy and browser", async () => {
		const scenario = new TestScenario({ name: "own proxies", components: [payment] }).init((t) => {
			t.use(payment)
				.onRequest("charge", charge)
				.mockResponse(({ body }) => ({ code: 200, body: { paymentId: `P-${body.amount}` } }));
		});
		const cases = amounts.map((amount) =>
			testCase(`pays ${amount}`, (t) => {
				const gateway = newGateway(() => shop.port, `gateway ${amount}`);
				const requests = t.use(gateway);
				const ui = t.use(newBrowser(() => gateway.address, {}, `ui ${amount}`)).page(checkout);
				ui.open().fill("amount", String(amount)).click("pay");
				requests.waitRequest("createOrder", createOrder).assert(({ body }) => body.amount === amount);
				ui.expect("status").toHaveText(`Paid P-${amount}`);
			})
		);
		const { testCases } = await scenario.run(...cases);
		expect(testCases.map(({ error }) => error)).toEqual(amounts.map(() => undefined));
	});

	it("an API on another port has the mark only with credentials", async () => {
		const api = await startSite({});
		const front = newGateway(() => site.port, "front");
		const behind = newGateway(() => api.port, "api");
		const browser = newBrowser(() => front.address);
		try {
			const call = async (credentials: "include" | "same-origin") => {
				const { testCases } = await runCases([front, behind, browser], {
					calls: (t) => {
						const ui = t.use(browser);
						ui.run("address of the API", ({ page }) =>
							page.addInitScript((port) => {
								Object.assign(window, { apiUrl: `http://localhost:${port}` });
							}, behind.address.port)
						);
						ui.page(plain).open();
						ui.run("call it", ({ page }) =>
							page.evaluate(async (mode) => {
								await fetch(`${Reflect.get(window, "apiUrl")}/api/poll`, { credentials: mode });
							}, credentials)
						);
						t.use(behind)
							.waitRequest("poll", { ...poll, matcher: ui.sent })
							.timeout(300);
					},
				});
				return testCases[0].failure?.code ?? "passed";
			};
			expect([await call("include"), await call("same-origin")]).toEqual(["passed", "ERR_WAIT_TIMEOUT"]);
			expect(api.seen).toHaveLength(2);
		} finally {
			await api.stop();
		}
	});
});

describe("T-16: more than one browser, more than one scenario", () => {
	it("two components have their own cookies", async () => {
		const buyer = newBrowser(() => shop, {}, "buyer");
		const seller = newBrowser(() => shop, {}, "seller");
		const { testCases } = await runCases([buyer, seller], {
			"two users": (t) => {
				for (const [who, name] of [
					[buyer, "anna"],
					[seller, "bert"],
				] as const) {
					t.use(who).page(login).open().fill("user", name).click("signIn").expect().toHaveURL("/");
				}
				t.use(buyer).page(checkout).expect("user").toHaveText("anna dark");
				t.use(seller).page(checkout).expect("user").toHaveText("bert dark");
			},
		});
		expect(testCases[0].error).toBeUndefined();
	});

	it("a kept browser forgets the login of the scenario before", async () => {
		const browser = newBrowser(() => site, { lifetime: "file" });
		const read: Array<string | null> = [];
		const reads = testCase("reads", (t) => {
			t.use(browser).page(plain).open();
			t.use(browser)
				.run("read", ({ page }) => page.evaluate(() => localStorage.getItem("theme")))
				.assert((theme) => {
					read.push(theme);
				});
		});
		try {
			const scenario = () => new TestScenario({ name: "kept", components: [browser] });
			const first = await scenario()
				.init((t) => {
					t.use(browser).page(board).open().expect("title").toHaveText("board");
				})
				.run(reads);
			const second = await scenario().run(reads);
			expect([first.error, second.error, read]).toEqual([undefined, undefined, ["dark", null]]);
			expect(browser.isStarted()).toBe(true);
		} finally {
			await browser.stop();
		}
	});
});
