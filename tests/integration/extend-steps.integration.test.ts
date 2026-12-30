/**
 * withSteps(): more steps on a component of testurio and on one of testurio/extend. The given component stays as it
 * was, and for a scenario both are the same one.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { Client, HttpProtocol, Server, type TestCaseBuilder, type TestCaseResult } from "testurio";
import { defineComponent, withSteps } from "testurio/extend";
import { afterAll, describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { runCase, runCases } from "../helpers/run-case";
import { kitClient } from "../kit/client";
import { terminal } from "../kit/terminal";
import { withLogin } from "../kit/with-login";

const FOLDER = path.resolve(import.meta.dirname, "../../temp/extend-steps", randomUUID());
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));

const till = () => terminal("till", { parts: { name: "field", go: "key", missing: "key" } as const, dir: FOLDER });

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: { code: 201; body: { n: number } };
	};
}
const BUY = { method: "POST", path: "/buy" } as const;

/** A shop and a client of it. `sent` is filled by the mock of `answers` */
function shopAndClient() {
	const shop = new Server("shop", {
		protocol: new HttpProtocol<Shop>(),
		listenAddress: { host: "localhost", port: 0 },
	});
	const api = new Client("api", { protocol: new HttpProtocol<Shop>(), targetAddress: () => shop.address });
	const sent: number[] = [];
	const answer = ({ body }: Shop["buy"]["request"]) => {
		sent.push(body.n);
		return { code: 201, body } as const;
	};
	return { shop, api, sent, answer };
}

const names = (result: TestCaseResult) => result.steps.map(({ description }) => description);
const textOf = (result: TestCaseResult) => readable(result.error ?? "");
/** The line after the one that calls it */
const nextLine = () => Number(new Error().stack?.split("\n")[2]?.match(/:(\d+):\d+\)?$/)?.[1]) + 1;
const at = (line: number) => `tests/integration/extend-steps.integration.test.ts:${line}:`;

function refusalOf(act: () => unknown): unknown {
	try {
		act();
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("T-10: more steps on a component", () => {
	it("T-10: two variants of a component of the kit run their own step, and the given one has none", async () => {
		const given = till();
		const inA = withSteps(given, (steps) => ({ login: (user: string) => steps.menu("/a").type("name", user) }));
		const inB = withSteps(given, (steps) => ({ login: (user: string) => steps.menu("/b").type("name", user) }));
		let has: boolean[] = [];

		const result = await runCase([given], (test) => {
			test.use(inA).login("ann");
			test.use(inB).login("bob");
			has = ["login" in test.use(inA), "login" in test.use(inB), "login" in test.use(given)];
			test.use(given).menu("/");
		});

		expect(textOf(result)).toBe("");
		expect(names(result)).toEqual(["menu /a", "type name", "menu /b", "type name", "menu /"]);
		expect(has).toEqual([true, true, false]);
	});

	it("T-10: two variants of a component of testurio run their own step", async () => {
		const { shop, api, sent, answer } = shopAndClient();
		const sends = (n: number) =>
			withSteps(api, (steps) => ({
				send: () => {
					steps.request("buy", { ...BUY, body: { n } });
					return steps.onResponse("buy");
				},
			}));
		const [one, two] = [sends(1), sends(2)];
		let has: boolean[] = [];

		const result = await runCase([shop, api], (test) => {
			test.use(shop).onRequest("buy", BUY).mockResponse(answer);
			test
				.use(one)
				.send()
				.assert(({ body }) => body.n === 1);
			test
				.use(two)
				.send()
				.assert(({ body }) => body.n === 2);
			has = ["send" in test.use(one), "send" in test.use(api)];
		});

		expect(textOf(result)).toBe("");
		expect(result.status).toBe("passed");
		expect(sent).toEqual([1, 2]);
		expect(has).toEqual([true, false]);
	});

	it("T-10: a variant in the list of the scenario is the same running component as the given one", async () => {
		const { shop, api, sent, answer } = shopAndClient();
		const mocked = withSteps(shop, (steps) => ({
			sells: () => steps.onRequest("buy", BUY).mockResponse(answer),
		}));

		const result = await runCase([mocked, api], (test) => {
			test.use(mocked).sells();
			test.use(api).request("buy", { ...BUY, body: { n: 7 } });
			test.use(shop).waitRequest("buy", BUY);
			test
				.use(api)
				.onResponse("buy")
				.assert(({ code }) => code === 201);
		});

		expect(textOf(result)).toBe("");
		expect(result.status).toBe("passed");
		expect(sent).toEqual([7]);
	});

	it("T-10: one start, and in a test case one resource for the given component and its variant", async () => {
		let starts = 0;
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: () => ++starts,
			testCase: { open: (): string[] => [] },
			steps: (make) => ({
				put: (item: string) =>
					make.action(item, async ({ own }) => {
						(await own()).push(item);
					}),
				items: () => make.call("items", async ({ own }) => (await own()).join()),
			}),
		});
		const filled = withSteps(box, (steps) => ({
			fill: () => {
				steps.put("a");
				steps.put("b");
			},
		}));

		const results = await runCases([filled], {
			one: (test) => {
				test.use(filled).fill();
				test.use(box).put("c");
				test
					.use(filled)
					.items()
					.assert((all) => all === "a,b,c");
			},
			two: (test) => {
				test.use(box).put("z");
				test
					.use(filled)
					.items()
					.assert((all) => all === "z");
			},
		});

		expect(results.testCases.map(textOf)).toEqual(["", ""]);
		expect(starts).toBe(1);
	});

	it("T-10: each test case has its own added steps", async () => {
		const given = till();
		const counting = withSteps(given, (steps) => {
			let count = 0;
			return { next: () => steps.menu(`/${++count}`) };
		});
		const twice = (test: TestCaseBuilder) => {
			const steps = test.use(counting);
			steps.next();
			steps.next();
		};

		const results = await runCases([given], { one: twice, two: twice });

		expect(results.testCases.map(names)).toEqual([
			["menu /1", "menu /2"],
			["menu /1", "menu /2"],
		]);
	});

	it("T-10: added steps in the middle of a chain, after a matcher, and added twice", async () => {
		const given = till();
		const first = withSteps(given, (steps) => ({
			login: (user: string) => steps.menu("/login").type("name", user),
			leave: () => steps.press("go"),
		}));
		const second = withSteps(first, (steps) => ({
			both: () => {
				steps.login("x");
				return steps.leave();
			},
		}));
		const login = ["menu /login", "type name"];

		const result = await runCase([given], (test) => {
			const steps = test.use(second);
			steps.menu("/").login("ann").press("go").expect("name").toShow("ann");
			steps.expect("name").toShow("ann").login("bob");
			steps.leave();
			steps.both();
		});

		expect(textOf(result)).toBe("");
		expect(names(result)).toEqual([
			"menu /",
			...login,
			"press go",
			"expect name toShow",
			"expect name toShow",
			...login,
			"press go",
			...login,
			"press go",
		]);
	});

	it("T-10: a step that fails inside an added step has its own name and the line of the test", async () => {
		const paying = withSteps(till(), (steps) => ({ pay: () => steps.press("missing") }));
		let line = 0;

		const result = await runCase([paying], (test) => {
			const steps = test.use(paying);
			line = nextLine();
			steps.pay();
		});

		expect(result.status).not.toBe("passed");
		expect(textOf(result)).toContain('press("missing")');
		expect(textOf(result)).toContain(at(line));
	});

	it("T-10: a check that fails inside an added step of testurio has the line of the test", async () => {
		const { shop, api, answer } = shopAndClient();
		const buying = withSteps(api, (steps) => ({
			buy: () => {
				steps.request("buy", { ...BUY, body: { n: 1 } });
				steps.onResponse("buy").assert("sold two", ({ body }) => body.n === 2);
			},
		}));
		let line = 0;

		const result = await runCase([shop, api], (test) => {
			test.use(shop).onRequest("buy", BUY).mockResponse(answer);
			const steps = test.use(buying);
			line = nextLine();
			steps.buy();
		});

		expect(result.status).toBe("failed");
		expect(textOf(result)).toContain("sold two");
		expect(textOf(result)).toContain('Client "api"');
		expect(textOf(result)).toContain(at(line));
	});

	it("T-10: an added step comes before a recorder that answers every name", async () => {
		const done: string[] = [];
		const any = defineComponent({
			kind: "Any",
			name: "any",
			steps: (make) => {
				interface Calls {
					press(name: string): this;
					hover(name: string): this;
				}
				const calls: Calls = new Proxy(
					{ press: () => calls, hover: () => calls },
					{
						get: (_, method) => (name: string) => {
							make.action(name, () => {
								done.push(`${String(method)} ${name}`);
							});
							return calls;
						},
					}
				);
				return calls;
			},
		});
		const more = withSteps(any, (steps) => ({ login: (user: string) => steps.press(`as ${user}`) }));

		const result = await runCase([any], (test) => {
			test.use(more).hover("a").login("ann").press("b");
		});

		expect(textOf(result)).toBe("");
		expect(done).toEqual(["hover a", "press as ann", "press b"]);
	});

	it("T-10: added steps as an instance of a derived class or frozen, on steps that are frozen", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) =>
				Object.freeze({
					go: (name: string) => make.action(name, () => {}),
					list: Object.freeze({ first: () => make.action("first", () => {}) }),
				}),
		});
		class Base {
			readonly steps: { go(name: string): void };
			constructor(steps: { go(name: string): void }) {
				this.steps = steps;
			}
			login(user: string) {
				this.steps.go(user);
				return this;
			}
		}
		class More extends Base {
			logout() {
				this.steps.go("out");
				return this;
			}
		}
		const derived = withSteps(box, (steps) => new More(steps));
		const frozen = withSteps(box, (steps) => Object.freeze({ leave: () => steps.go("left") }));
		let has: boolean[] = [];

		const result = await runCase([box], (test) => {
			test.use(derived).login("ann").logout();
			test.use(frozen).leave();
			test.use(frozen).go("x");
			test.use(derived).list.first();
			has = ["login" in test.use(derived), "logout" in test.use(derived), "login" in test.use(box)];
		});

		expect(textOf(result)).toBe("");
		expect(names(result)).toEqual(["go ann", "go out", "go left", "go x", "first first"]);
		expect(has).toEqual([true, true, false]);
	});

	it("T-10: a name that the component has already is an error at use()", async () => {
		const { shop } = shopAndClient();
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ open: () => make.action(() => {}) }),
		});
		class Taken {
			open() {}
		}
		const more = withSteps(box, () => ({ shut: () => {} }));
		// @ts-expect-error the name is there already
		const asObject = withSteps(box, () => ({ open: () => {} }));
		// @ts-expect-error a name that is there already, as a method of a class
		const asClass = withSteps(box, () => new Taken());
		// @ts-expect-error a name of testurio
		const ofTesturio = withSteps(shop, () => ({ onRequest: () => {} }));
		// @ts-expect-error a step that was added before
		const addedBefore = withSteps(more, () => ({ shut: () => {} }));
		const told: unknown[] = [];

		await runCase([box, shop], (test) => {
			told.push(
				refusalOf(() => test.use(asObject)),
				refusalOf(() => test.use(asClass)),
				refusalOf(() => test.use(ofTesturio)),
				refusalOf(() => test.use(addedBefore))
			);
		});

		expect(told).toMatchObject(["open", "open", "onRequest", "shut"].map(() => ({ code: "ERR_INVALID_OPTION" })));
		for (const [index, name] of ["open", "open", "onRequest", "shut"].entries()) {
			expect(String(told[index])).toContain("withSteps()");
			expect(String(told[index])).toContain(`"${name}"`);
		}
	});

	it("T-10: one withLogin() for a component of testurio and for one of the kit, and only once", async () => {
		interface Users {
			login: {
				request: { method: "POST"; path: "/login"; body: { user: string } };
				response: { code: 200; body: { token: string } };
			};
		}
		const protocol = new HttpProtocol<Users>();
		const server = new Server("users", { protocol, listenAddress: { host: "localhost", port: 0 } });
		const options = { protocol, targetAddress: () => server.address };
		const native = withLogin(new Client("native", options));
		const own = withLogin(kitClient("own", options));
		// @ts-expect-error it has the step already
		const nativeTwice = withLogin(native);
		// @ts-expect-error it has the step already
		const ownTwice = withLogin(own);
		const users: string[] = [];
		const told: unknown[] = [];

		const result = await runCase([server, native, own], (test) => {
			test
				.use(server)
				.onRequest("login", { method: "POST", path: "/login" })
				.mockResponse(({ body }) => {
					users.push(body.user);
					return { code: 200, body: { token: body.user } };
				});
			test.use(native).login("ann");
			test
				.use(native)
				.onResponse("login")
				.assert(({ body }) => body.token === "ann");
			test.use(own).login("bob");
			test
				.use(own)
				.onResponse("login")
				.assert(({ body }) => body.token === "bob");
			told.push(
				refusalOf(() => test.use(nativeTwice)),
				refusalOf(() => test.use(ownTwice))
			);
		});

		expect(textOf(result)).toBe("");
		expect(users.sort()).toEqual(["ann", "bob"]);
		expect(told).toMatchObject([{ code: "ERR_INVALID_OPTION" }, { code: "ERR_INVALID_OPTION" }]);
	});
});
