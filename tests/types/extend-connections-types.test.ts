/**
 * Right and wrong uses of what ties events together and of work that goes on: `from`, `as`, `reject()`, `track()`,
 * `signal`, `.timeout()` of a call, and the steps of the rebuilt components. A wrong use must not compile.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import { HttpProtocol, type IMQAdapter, type TestCaseBuilder } from "testurio";
import { defineComponent, event } from "testurio/extend";
import { expect, expectTypeOf, it } from "vitest";
import { kitAsyncServer } from "../kit/async-server.js";
import { kitClient } from "../kit/client.js";
import { kitAsyncClient, kitSubscriber } from "../kit/rest.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(_: Equal<A, B>) => {};

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: { code: 201; body: { id: string } };
	};
}
interface Chat {
	clientMessages: { hello: { n: number } };
	serverMessages: { news: { text: string } };
}
const buy = { method: "POST", path: "/buy" } as const;
const listenAddress = { host: "localhost", port: 0 };
/** Nothing of it is called */
const broker: IMQAdapter<{ payload: unknown }> = {
	type: "memory",
	dispose: async () => {},
	createPublisher: () => Promise.reject(new Error("not used")),
	createSubscriber: () => Promise.reject(new Error("not used")),
};
const chat = kitAsyncServer("chat", { protocol: new TcpProtocol<Chat>(), listenAddress });
const api = kitClient("api", { protocol: new HttpProtocol<Shop>(), targetAddress: listenAddress });
const orders = kitSubscriber<{ orders: { id: string } }>("orders", broker);
const ann = kitAsyncClient("ann", { protocol: new TcpProtocol<Chat>(), targetAddress: listenAddress });

/** Never called: the names and the types of the steps are what counts */
type Steps = (test: TestCaseBuilder) => void;

it("T-23: the users of the rebuilt components", () => {
	const uses: Steps = (test) => {
		const a = test.use(api);
		a.request("buy", { ...buy, body: { n: 1 } });
		a.onResponse("buy")
			.transform((r) => ({ ...r, body: { id: "" } }))
			.assert((r) => {
				same<typeof r.body.id, string>(true);
				return true;
			});
		a.onResponse("buy").drop();
		a.poll("buy", { ...buy, body: { n: 1 } })
			.retry((r) => r.body.id === "")
			.timeout(5)
			.assert((r) => r.code === 201);
		// @ts-expect-error wrong body
		a.request("buy", { ...buy, body: { n: "1" } });
		// @ts-expect-error unknown operation
		a.request("sell", { ...buy, body: { n: 1 } });
		// @ts-expect-error transform() keeps the type of the message
		a.onResponse("buy").transform((r) => r.body.id.length);
		// @ts-expect-error a limit is a number
		a.poll("buy", { ...buy, body: { n: 1 } }).timeout("5");

		const c = test.use(chat);
		c.waitConnection("ann");
		c.sendEvent("ann", "news", { text: "" });
		c.sendEvent("ann", "news", () => ({ text: "" }));
		c.onMessage("hello", { linkId: "ann", matcher: ({ n }) => n > 1 }).mockEvent("news", ({ n }) => ({
			text: String(n),
		}));
		c.waitMessage("hello", { as: "ann" }).timeout(5);
		// @ts-expect-error a name is a text
		c.waitMessage("hello", { linkId: 1 });
		// @ts-expect-error a wrong payload of the named event
		c.onMessage("hello").mockEvent("news", () => ({ text: 1 }));
		// @ts-expect-error unknown message
		c.waitMessage("news");
		// @ts-expect-error transform() keeps the type of the message
		c.onMessage("hello").transform(({ n }) => String(n));
		// @ts-expect-error
		c.waitMessage("hello").transform(async ({ n }) => String(n));
		// @ts-expect-error
		c.onEvent("news").transform(({ text }) => text.length);
		// @ts-expect-error
		c.waitEvent("news").transform(({ text }) => text.length);

		const [q, e] = [test.use(orders), test.use(ann)];
		q.onMessage("orders")
			.transform((order) => ({ id: `${order.id}!` }))
			.drop();
		e.waitEvent("news")
			.transform((news) => news)
			.drop();
		e.sendMessage("hello", { n: 1 });
		// @ts-expect-error
		q.onMessage("orders").transform((order) => order.id.length);
		// @ts-expect-error
		q.waitMessage("orders").transform((order) => order.id.length);
		// @ts-expect-error unknown topic
		q.onMessage("users");
		// @ts-expect-error
		e.onEvent("news").transform(({ text }) => text.length);
		// @ts-expect-error
		e.waitEvent("news").transform(({ text }) => text.length);
		// @ts-expect-error wrong payload
		e.sendMessage("hello", { n: "1" });
	};
	expect(uses).toBeTypeOf("function");
});

const tick = event<number, string>("tick");
const tock = event<number, never, { id: number }>("tock");

it("T-23: the author of a component with connections and work that goes on", () => {
	const clock = defineComponent({
		kind: "Clock",
		name: "clock",
		start: ({ emit, reject, track, signal }) => {
			const request = new AbortController();
			signal.addEventListener("abort", () => request.abort(signal.reason));
			track(Promise.resolve(1));
			track(emit(tick, 1));
			// @ts-expect-error a function is no work
			track(() => {});
			// @ts-expect-error nothing is no work
			track();
			// @ts-expect-error where it comes from is missing
			void emit(tock, 1);
			void emit(tock, 1, { id: 1 });
			reject(new Error("x"), { event: tick });
			reject(new Error("x"), { from: { id: 1 } });
			reject(new Error("x"), { event: tock, from: { id: 1 } });
			// @ts-expect-error neither an event nor where it comes from
			reject(new Error("x"), {});
			// @ts-expect-error an error, not a text
			reject("x", { event: tick });
			// @ts-expect-error a text is no event
			reject(new Error("x"), { event: "tick" });
			// @ts-expect-error a name is not where it comes from
			reject(new Error("x"), { from: "ann" });
			return { rate: 5 };
		},
		hooksReady: async ({ operations, own, state }) => {
			same<typeof operations, readonly string[]>(true);
			same<typeof state.rate, number>(true);
			same<Awaited<ReturnType<typeof own>>, undefined>(true);
		},
		steps: (make) => ({
			send: () =>
				make.action(({ signal, track }) => {
					same<typeof signal, AbortSignal>(true);
					track(fetch("http://localhost", { signal }));
				}),
			get: () => make.call("get", ({ signal }) => signal.aborted).timeout(5),
			named: () =>
				make.action(async ({ from }) => {
					expectTypeOf((await from(tock, "a")).id).toEqualTypeOf<number>();
					// @ts-expect-error a name is a text
					await from(tock, 1);
					// @ts-expect-error from() needs a name
					await from(tock);
				}),
			onTock: () => make.on(tock, { from: "a" }),
			onTockOf: () => make.on(tock, { from: { id: 1 } }),
			waitTock: () => make.wait(tock, { as: "a" }).timeout(5),
			// @ts-expect-error a number is no sender of this event
			wrongFrom: () => make.on(tock, { from: 1 }),
			// @ts-expect-error nor is another object
			otherFrom: () => make.wait(tock, { from: { id: "1" } }),
			// @ts-expect-error a name is a text
			wrongAs: () => make.wait(tock, { as: 1 }),
			// @ts-expect-error a hook has no limit
			hookLimit: () => make.on(tick).timeout(5),
			// @ts-expect-error an action has no limit
			actionLimit: () => make.action(() => {}).timeout(5),
		}),
	});
	expect(clock.name).toBe("clock");
	// @ts-expect-error hooksReady is a function
	expect(() => defineComponent({ kind: "K", name: "k", hooksReady: true, steps: () => ({}) })).toThrow("hooksReady");
});

defineComponent({
	kind: "Life",
	name: "life",
	start: () => ({ rate: 1 }),
	testCase: { open: () => "part" },
	resume: (state) => {
		same<typeof state.rate, number>(true);
	},
	testCaseFailed: ({ state, own, testCase: one, attach, warn }) => {
		same<typeof state.rate, number>(true);
		same<typeof own, string | undefined>(true);
		same<typeof one.name, string>(true);
		warn("life/SLOW", "x");
		attach({ name: "Log", contentType: "text/plain", path: "/a" });
		// @ts-expect-error a code of a module has its name
		warn("SLOW", "x");
		// @ts-expect-error a file without its type
		attach({ name: "Log", path: "/a" });
	},
	stepsEnded: ({ own, failed }) => {
		same<typeof own, string | undefined>(true);
		same<typeof failed, boolean>(true);
	},
	steps: () => ({}),
});
it("a function at the end of a life that is none is refused by the compiler, and in JavaScript", () => {
	// @ts-expect-error resume is a function
	expect(() => defineComponent({ kind: "K", name: "k", resume: true, steps: () => ({}) })).toThrow("resume");
	expect(() =>
		// @ts-expect-error testCaseFailed is a function
		defineComponent({ kind: "K", name: "k", testCaseFailed: "screen", steps: () => ({}) })
	).toThrow("testCaseFailed");
	// @ts-expect-error there is no function at the end of init()
	expect(() => defineComponent({ kind: "K", name: "k", initEnded: () => {}, steps: () => ({}) })).toThrow("initEnded");
});
