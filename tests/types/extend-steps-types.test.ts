/**
 * withSteps() of testurio/extend: the steps of the component keep their types beside the new ones, and what does not
 * compile. The compiler checks this, here against the sources and in tests/packages against the built packages with
 * three compilers.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { createRedisAdapter } from "@testurio/adapter-redis";
import { TcpProtocol } from "@testurio/protocol-tcp";
import {
	AsyncClient,
	AsyncServer,
	Client,
	DataSource,
	HttpProtocol,
	Publisher,
	Server,
	Subscriber,
	type TestCaseBuilder,
	type TestScenarioConfig,
} from "testurio";
import { defineComponent, type WithSteps, withSteps } from "testurio/extend";
import { describe, expectTypeOf, it } from "vitest";
import { kitClient } from "../kit/client.js";
import { kitServer } from "../kit/server.js";
import { terminal } from "../kit/terminal.js";
import { withLogin } from "../kit/with-login.js";

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: { code: 201; body: { id: string } };
	};
}
interface Users {
	login: {
		request: { method: "POST"; path: "/login"; body: { user: string } };
		response: { code: 200; body: { token: string } };
	};
	buy: Shop["buy"];
}
/** This login needs a password as well, which the shared step does not send */
interface Strict {
	login: {
		request: { method: "POST"; path: "/login"; body: { user: string; password: string } };
		response: { code: 200; body: { token: string } };
	};
}
interface Chat {
	clientMessages: { hello: { n: number } };
	serverMessages: { news: { text: string } };
}
interface Topics {
	users: { name: string };
}

const BUY = { method: "POST", path: "/buy" } as const;
const address = { host: "localhost", port: 0 };
const protocol = new HttpProtocol<Shop>();
const users = new HttpProtocol<Users>();
const api = new Client("api", { protocol: users, targetAddress: address });
const shop = new Server("shop", { protocol, listenAddress: address });
const parts = { amount: "field", pay: "key", status: "text" } as const;
const till = () => terminal("till", { parts, dir: "temp" });

/** Never called: the names and the types of the steps are what counts */
type Steps = (test: TestCaseBuilder) => void;

describe("T-24: more steps on a component of testurio", () => {
	it("T-24: Client: the steps of testurio and the new ones have their types", () => {
		const more = withSteps(api, (steps) => ({
			login(user: string) {
				steps.request("login", { method: "POST", path: "/login", body: { user } });
				return steps.onResponse("login");
			},
		}));
		const right: Steps = (test) => {
			const given = test.use(api);
			const steps = test.use(more);
			expectTypeOf(steps.request).toEqualTypeOf(given.request);
			expectTypeOf(steps.onResponse).toEqualTypeOf(given.onResponse);
			expectTypeOf(steps.waitResponse).toEqualTypeOf(given.waitResponse);
			expectTypeOf(steps.login).parameters.toEqualTypeOf<[user: string]>();
			steps.login("ann").assert(({ body }) => {
				expectTypeOf(body.token).toEqualTypeOf<string>();
				return true;
			});
			const sent = steps.request("buy", { ...BUY, body: { n: 1 } });
			sent.onResponse().assert(({ body }) => {
				expectTypeOf(body.id).toEqualTypeOf<string>();
				return true;
			});
		};
		const wrong: Steps = (test) => {
			const steps = test.use(more);
			// @ts-expect-error a wrong operation
			steps.request("sell", { ...BUY, body: { n: 1 } });
			// @ts-expect-error a wrong body
			steps.request("buy", { method: "POST", path: "/buy", body: { n: "one" } });
			// @ts-expect-error no such step
			steps.logout();
			// @ts-expect-error a wrong argument of the added step
			steps.login(5);
			// @ts-expect-error the given one has no such step
			test.use(api).login("ann");
		};
		expectTypeOf([right, wrong]).toBeArray();
	});

	it("T-24: Server: its address, its hooks and the new step", () => {
		const more = withSteps(shop, (steps) => ({
			sells: (id: string) => steps.onRequest("buy", BUY).mockResponse(() => ({ code: 201, body: { id } })),
		}));
		expectTypeOf(more.name).toEqualTypeOf<string>();
		const config: TestScenarioConfig = { name: "s", components: [more] };
		const right: Steps = (test) => {
			const given = test.use(shop);
			const steps = test.use(more);
			expectTypeOf(steps.onRequest).toEqualTypeOf(given.onRequest);
			expectTypeOf(steps.waitRequest).toEqualTypeOf(given.waitRequest);
			steps.sells("1");
			// Read only here: before the start a server has no address
			expectTypeOf(more.address).toEqualTypeOf<typeof shop.address>();
		};
		const wrong: Steps = (test) => {
			const hook = test.use(more).onRequest("buy", BUY);
			// @ts-expect-error a wrong answer
			hook.mockResponse(() => ({ code: 201, body: { id: 1 } }));
			// @ts-expect-error a wrong operation
			test.use(more).onRequest("sell", BUY);
		};
		expectTypeOf([config, right, wrong]).toBeArray();
	});

	it("T-24: AsyncServer and AsyncClient", () => {
		const chat = new AsyncServer("chat", { protocol: new TcpProtocol<Chat>(), listenAddress: address });
		const ann = new AsyncClient("ann", { protocol: new TcpProtocol<Chat>(), targetAddress: address });
		const news = withSteps(chat, (steps) => ({ tell: (text: string) => steps.broadcast("news", { text }) }));
		const greets = withSteps(ann, (steps) => ({ greet: (n: number) => steps.sendMessage("hello", { n }) }));
		const right: Steps = (test) => {
			expectTypeOf(test.use(news).onMessage).toEqualTypeOf(test.use(chat).onMessage);
			expectTypeOf(test.use(news).sendEvent).toEqualTypeOf(test.use(chat).sendEvent);
			expectTypeOf(test.use(greets).sendMessage).toEqualTypeOf(test.use(ann).sendMessage);
			expectTypeOf(test.use(greets).waitEvent).toEqualTypeOf(test.use(ann).waitEvent);
			test.use(news).tell("hi");
			test.use(greets).greet(1);
			test
				.use(greets)
				.onEvent("news")
				.assert(({ text }) => {
					expectTypeOf(text).toEqualTypeOf<string>();
					return true;
				});
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error a wrong name of a message
			test.use(news).onMessage("bye");
			// @ts-expect-error a wrong message
			test.use(greets).sendMessage("hello", { n: "1" });
			// @ts-expect-error a wrong argument of the added step
			test.use(greets).greet("1");
			// @ts-expect-error a step of the other component
			test.use(greets).tell("hi");
		};
		expectTypeOf([right, wrong]).toBeArray();
	});

	it("T-24: Publisher, Subscriber and DataSource", () => {
		const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
		const publisher = new Publisher<Topics>("out", { adapter: kafka });
		const subscriber = new Subscriber<Topics>("in", { adapter: kafka });
		const cache = new DataSource("cache", { adapter: createRedisAdapter({ host: "localhost" }) });
		const joins = withSteps(publisher, (steps) => ({
			join: (name: string) => steps.publish("users", { name }),
		}));
		const joined = withSteps(subscriber, (steps) => ({ joined: () => steps.waitMessage("users") }));
		const stored = withSteps(cache, (steps) => ({
			stored: (key: string) => steps.exec((client) => client.get(key)),
		}));
		const right: Steps = (test) => {
			expectTypeOf(test.use(joins).publish).toEqualTypeOf(test.use(publisher).publish);
			expectTypeOf(test.use(joined).onMessage).toEqualTypeOf(test.use(subscriber).onMessage);
			expectTypeOf(test.use(stored).exec).toEqualTypeOf(test.use(cache).exec);
			test.use(joins).join("ann");
			test
				.use(joined)
				.joined()
				.assert(({ payload }) => {
					expectTypeOf(payload.name).toEqualTypeOf<string>();
					return true;
				});
			test
				.use(stored)
				.stored("a")
				.assert((value) => {
					expectTypeOf(value).toEqualTypeOf<string | null>();
					return true;
				});
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error a wrong payload
			test.use(joins).publish("users", { name: 1 });
			// @ts-expect-error a wrong argument of the added step
			test.use(joins).join(1);
			const hook = test.use(joined).joined();
			// @ts-expect-error a field that the message does not have
			hook.assert(({ payload }) => payload.age);
			// @ts-expect-error a wrong argument of the added step
			test.use(stored).stored(1);
		};
		expectTypeOf([right, wrong]).toBeArray();
	});
});

describe("T-24: more steps on a component of the kit", () => {
	it("T-24: what the module exposes, its steps and the new ones", () => {
		const given = kitServer("kit", { protocol, listenAddress: address });
		const more = withSteps(given, (steps) => ({ expectsOne: () => steps.waitRequest("buy", BUY) }));
		const right: Steps = (test) => {
			expectTypeOf(test.use(more).onRequest).toEqualTypeOf(test.use(given).onRequest);
			test.use(more).expectsOne().timeout(5);
			// Read only here: before the start a server has no address
			expectTypeOf(more.address).toEqualTypeOf<typeof given.address>();
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error a wrong operation
			test.use(more).onRequest("sell", BUY);
			// @ts-expect-error the given one has no such step
			test.use(given).expectsOne();
		};
		expectTypeOf([right, wrong]).toBeArray();
	});

	it("T-24: added twice", () => {
		const more = withSteps(shop, (steps) => ({
			buyTwice: () => {
				steps.waitRequest("buy", BUY);
				return steps.waitRequest("buy", BUY);
			},
		}));
		const twice = withSteps(more, (steps) => ({
			four: () => {
				steps.buyTwice();
				steps.buyTwice();
			},
		}));
		const right: Steps = (test) => {
			const steps = test.use(twice);
			steps.four();
			steps.buyTwice().timeout(5);
			steps.onRequest("buy", BUY);
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error the given one has no such step
			test.use(shop).buyTwice();
			// @ts-expect-error the step of the second time only
			test.use(more).four();
		};
		expectTypeOf([right, wrong]).toBeArray();
		// @ts-expect-error a step that was added before
		const taken = () => withSteps(more, () => ({ buyTwice: () => {} }));
		expectTypeOf(taken).toBeFunction();
	});

	it("T-24: added steps as a class", () => {
		class More {
			readonly steps: { waitRequest(name: "buy", route: typeof BUY): unknown };
			constructor(steps: More["steps"]) {
				this.steps = steps;
			}
			buyOnce() {
				this.steps.waitRequest("buy", BUY);
			}
		}
		class Taken {
			onRequest() {}
		}
		const right: Steps = (test) => {
			test.use(withSteps(shop, (steps) => new More(steps))).buyOnce();
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error no such step
			test.use(withSteps(shop, (steps) => new More(steps))).buyTwice();
		};
		// @ts-expect-error a name that is there already, as a method of a class
		const taken = () => withSteps(shop, () => new Taken());
		expectTypeOf([right, wrong, taken]).toBeArray();
	});

	it("T-24: a name that is there already, and what is no component", () => {
		const wrong = [
			// @ts-expect-error a name of testurio
			() => withSteps(shop, () => ({ onRequest: () => {} })),
			// @ts-expect-error a name of testurio beside a new one
			() => withSteps(shop, () => ({ sells: () => {}, waitRequest: () => {} })),
			// @ts-expect-error a name of the module
			() => withSteps(till(), () => ({ press: () => {} })),
			// @ts-expect-error not a component
			() => withSteps({ name: "shop" }, () => ({})),
			// @ts-expect-error the steps of a test case are not a component
			(test: TestCaseBuilder) => withSteps(test.use(shop), () => ({})),
		];
		expectTypeOf(wrong).toBeArray();
	});

	it("T-24: the type of the result can be written", () => {
		type Pinging = WithSteps<Client<HttpProtocol<Users>>, { ping(): void }>;
		const pinging = (client: Client<HttpProtocol<Users>>): Pinging => withSteps(client, () => ({ ping: () => {} }));
		const right: Steps = (test) => {
			test.use(pinging(api)).ping();
			expectTypeOf(test.use(pinging(api)).request).toEqualTypeOf(test.use(api).request);
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error no such step
			test.use(pinging(api)).pong();
		};
		expectTypeOf([right, wrong]).toBeArray();
	});
});

describe("T-24: one withLogin() for every component that can send it", () => {
	const options = { protocol: users, targetAddress: address };

	it("T-24: for a component of testurio and for one of the kit", () => {
		const native = withLogin(new Client("native", options));
		const own = withLogin(kitClient("own", options));
		const right: Steps = (test) => {
			test.use(native).login("ann");
			test
				.use(native)
				.onResponse("login")
				.assert(({ body }) => {
					expectTypeOf(body.token).toEqualTypeOf<string>();
					return true;
				});
			test.use(own).login("bob");
			test.use(own).request("buy", { ...BUY, body: { n: 1 } });
		};
		const wrong: Steps = (test) => {
			// @ts-expect-error a wrong argument
			test.use(native).login(5);
			// @ts-expect-error a wrong argument
			test.use(own).login(5);
		};
		expectTypeOf([right, wrong]).toBeArray();
		const refused = [
			// @ts-expect-error it has the step already
			() => withLogin(native),
			// @ts-expect-error it has the step already
			() => withLogin(own),
			// @ts-expect-error a name of the shared step
			() => withSteps(own, () => ({ login: () => {} })),
		];
		expectTypeOf(refused).toBeArray();
	});

	it("T-24: not for a component without this request, or with a login that needs more", () => {
		const strict = { protocol: new HttpProtocol<Strict>(), targetAddress: address };
		const refused = [
			// @ts-expect-error this component has no login request
			() => withLogin(new Client("api", { protocol, targetAddress: address })),
			// @ts-expect-error a password is needed: for a component of testurio
			() => withLogin(new Client("strict", strict)),
			// @ts-expect-error for a component of the kit
			() => withLogin(kitClient("strict", strict)),
			() => {
				const written = defineComponent({
					kind: "K",
					name: "k",
					steps: (make) => ({
						request: (_: "login", sent: Strict["login"]["request"]) => {
							make.action(sent.body.password, () => {});
						},
					}),
				});
				// @ts-expect-error for steps of the kit with written types
				return withLogin(written);
			},
		];
		expectTypeOf(refused).toBeArray();
	});
});

describe("T-24: chains of a module whose methods return this", () => {
	const paying = () =>
		withSteps(till(), (steps) => ({
			login: (user: string) => steps.menu("/login").type("amount", user),
		}));

	it("T-24: an added step in the middle of a chain", () => {
		const till = paying();
		const right: Steps = (test) => {
			const steps = test.use(till);
			steps.menu("/").login("ann").press("pay").expect("status").toShow("x");
			steps.menu("/").expect("status").toShow("x").login("bob");
			steps.login("ann");
			steps.login("bob");
		};
		const wrong: Steps = (test) => {
			const steps = test.use(till);
			// @ts-expect-error a wrong argument of the added step
			steps.menu("/").login(5);
			// @ts-expect-error after an added step only the steps of the module
			steps.login("ann").login("bob");
			// @ts-expect-error a value has to be checked first
			steps.read("status").login("ann");
			// @ts-expect-error a wrong part
			steps.press("nothing");
		};
		expectTypeOf([right, wrong]).toBeArray();
	});
});
