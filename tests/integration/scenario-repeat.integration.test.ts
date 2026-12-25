/**
 * One scenario runs more than once.
 */

import { createServer } from "node:net";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	Client,
	DataSource,
	HttpProtocol,
	Publisher,
	Server,
	scenario,
	testCase,
} from "testurio";
import type { BaseComponent } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

interface Api {
	get: { request: { method: "GET"; path: "/x" }; response: { code: 200; body: { n: number } } };
}
interface Chat {
	clientMessages: { ping: { n: number } };
	serverMessages: { pong: { n: number } };
}

const GET = { method: "GET", path: "/x" } as const;

/** Notes every state that the start and the stop of a component lead to */
function watchStates(component: BaseComponent): string[] {
	const states: string[] = [component.getState()];
	const [start, stop] = [component.start.bind(component), component.stop.bind(component)];
	component.start = async () => {
		await start();
		states.push(component.getState());
	};
	component.stop = async () => {
		await stop();
		states.push(component.getState());
	};
	return states;
}

describe("run() again", () => {
	it("T-SCN-22: starts and stops every component again", async () => {
		const http = { host: "127.0.0.1", port: await getFreePort() };
		const ws = { host: "127.0.0.1", port: await getFreePort() };
		const server = new Server("srv", { protocol: new HttpProtocol<Api>(), listenAddress: http });
		const client = new Client("cli", { protocol: new HttpProtocol<Api>(), targetAddress: http });
		const chatServer = new AsyncServer("chat srv", { protocol: new WebSocketProtocol<Chat>(), listenAddress: ws });
		const chatClient = new AsyncClient("chat cli", { protocol: new WebSocketProtocol<Chat>(), targetAddress: ws });
		const publisher = new Publisher("pub", { adapter: createFakeMQAdapter() });
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const components = [server, client, chatServer, chatClient, publisher, db];
		const states = components.map(watchStates);
		const run = scenario({ name: "twice", components }).init((test) => {
			test
				.use(chatServer)
				.onMessage("ping")
				.mockEvent("pong", ({ n }) => ({ n }));
		});
		const all = testCase("all", (test) => {
			test.use(client).request("get", GET);
			test
				.use(server)
				.onRequest("get", GET)
				.mockResponse(() => ({ code: 200, body: { n: 1 } }));
			test
				.use(client)
				.onResponse("get")
				.assert(({ body }) => body.n === 1);
			const chat = test.use(chatClient);
			chat.connect();
			chat.sendMessage("ping", { n: 2 });
			chat.waitEvent("pong").assert(({ n }) => n === 2);
			test.use(publisher).publish("topic", { n: 3 });
			test
				.use(db)
				.exec("write", async (rows) => rows.query("insert"))
				.assert(({ rowCount }) => rowCount === 0);
		});

		for (let n = 0; n < 2; n++) {
			const result = await run.run(all);
			expect(result.passed, result.error ?? errorOf(result)).toBe(true);
		}

		for (const list of states) expect(list).toEqual(["created", "started", "stopped", "started", "stopped"]);
	});

	it("T-SCN-24: works after a failed start", async () => {
		const port = await getFreePort();
		const other = createServer();
		await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
		const server = new Server("srv", {
			protocol: new HttpProtocol<Api>(),
			listenAddress: { host: "127.0.0.1", port },
		});
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const run = scenario({ name: "port", components: [server, db] });
		const reads = testCase("reads", (test) => {
			test.use(db).exec("read", async (rows) => rows.get("x"));
		});

		const first = await run.run(reads);
		await new Promise((resolve) => other.close(resolve));
		const second = await run.run(reads);

		expect(first.testCases[0]).toMatchObject({ status: "broken", failure: { code: "ERR_COMPONENT_START" } });
		expect(second.passed, second.error).toBe(true);
	});
});
