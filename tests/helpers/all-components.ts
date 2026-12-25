/**
 * The same small exchange for every component that runs handlers: it receives `{ n: 1 }`.
 */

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
} from "testurio";
import type { Component } from "testurio/internal";
import { WebSocketProtocol } from "../../packages/protocol-ws/src";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";
import { getFreePort } from "./free-port";

export interface HttpService {
	getItem: { request: { method: "GET"; path: "/item" }; response: { code: 200; body: { n: number } } };
}

export interface WsService {
	clientMessages: { ping: { n: number } };
	serverMessages: { pong: { n: number } };
}

/** What the tests need of the hook builders */
export interface AnyHook {
	assert(description: string, predicate: (value: unknown) => unknown): unknown;
}

export interface Exchange {
	components: Component[];
	/** The component that receives */
	target: Component;
	/** The steps of the exchange; returns the hook of the receiving component */
	build(test: TestCaseBuilder): AnyHook;
}

const localhost = (port: number) => ({ host: "127.0.0.1", port });

async function httpPair() {
	const address = localhost(await getFreePort());
	const server = new Server("mock", { protocol: new HttpProtocol<HttpService>(), listenAddress: address });
	const client = new Client("api", { protocol: new HttpProtocol<HttpService>(), targetAddress: address });
	const onRequest = (test: TestCaseBuilder) =>
		test.use(server).onRequest("getItem", { method: "GET", path: "/item" }).timeout(1000);
	const request = (test: TestCaseBuilder) => {
		test.use(client).request("getItem", { method: "GET", path: "/item" });
		return test.use(client).onResponse("getItem").timeout(1000);
	};
	return { server, client, components: [server, client], onRequest, request };
}

async function wsPair() {
	const address = localhost(await getFreePort());
	const server = new AsyncServer("mock", { protocol: new WebSocketProtocol<WsService>(), listenAddress: address });
	const client = new AsyncClient("api", { protocol: new WebSocketProtocol<WsService>(), targetAddress: address });
	const send = (test: TestCaseBuilder) => {
		test.use(client).connect();
		test.use(client).sendMessage("ping", { n: 1 });
	};
	return { server, client, components: [server, client], send };
}

export const RECEIVERS = {
	Client: async (): Promise<Exchange> => {
		const { client, components, onRequest, request } = await httpPair();
		const build = (test: TestCaseBuilder) => {
			onRequest(test).mockResponse(() => ({ code: 200, body: { n: 1 } }));
			return request(test);
		};
		return { components, target: client, build };
	},
	Server: async (): Promise<Exchange> => {
		const { server, components, onRequest, request } = await httpPair();
		const build = (test: TestCaseBuilder) => {
			const hook = onRequest(test);
			request(test);
			return hook;
		};
		return { components, target: server, build };
	},
	AsyncClient: async (): Promise<Exchange> => {
		const { server, client, components, send } = await wsPair();
		const build = (test: TestCaseBuilder) => {
			test
				.use(server)
				.onMessage("ping")
				.mockEvent("pong", ({ n }) => ({ n }));
			send(test);
			return test.use(client).waitEvent("pong").timeout(1000);
		};
		return { components, target: client, build };
	},
	AsyncServer: async (): Promise<Exchange> => {
		const { server, components, send } = await wsPair();
		const build = (test: TestCaseBuilder) => {
			send(test);
			return test.use(server).waitMessage("ping").timeout(1000);
		};
		return { components, target: server, build };
	},
	Subscriber: async (): Promise<Exchange> => {
		const adapter = createFakeMQAdapter();
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const build = (test: TestCaseBuilder) => {
			test.use(publisher).publish("orders", { n: 1 });
			return test.use(subscriber).waitMessage("orders").timeout(1000);
		};
		return { components: [publisher, subscriber], target: subscriber, build };
	},
	DataSource: async (): Promise<Exchange> => {
		const store = new DataSource("db", { adapter: createFakeAdapter() });
		const build = (test: TestCaseBuilder) => test.use(store).exec(async () => ({ n: 1 }));
		return { components: [store], target: store, build };
	},
} satisfies Record<string, () => Promise<Exchange>>;

/** All of them, also those without handlers. They are never started. */
export function idleComponents() {
	const address = localhost(1);
	const queue = createFakeMQAdapter();
	return {
		client: new Client("api", { protocol: new HttpProtocol<HttpService>(), targetAddress: address }),
		server: new Server("mock", {
			protocol: new HttpProtocol<HttpService>(),
			listenAddress: address,
			targetAddress: localhost(2),
		}),
		asyncClient: new AsyncClient("api", { protocol: new WebSocketProtocol<WsService>(), targetAddress: address }),
		asyncServer: new AsyncServer("mock", { protocol: new WebSocketProtocol<WsService>(), listenAddress: address }),
		publisher: new Publisher("pub", { adapter: queue }),
		subscriber: new Subscriber("sub", { adapter: queue }),
		dataSource: new DataSource("db", { adapter: createFakeAdapter() }),
	};
}

/** Call a method with arguments that its types refuse */
export function call(target: object, method: string, ...args: unknown[]): unknown {
	const fn: unknown = Reflect.get(target, method);
	if (typeof fn !== "function") throw new Error(`There is no method ${method}()`);
	return fn.apply(target, args);
}
