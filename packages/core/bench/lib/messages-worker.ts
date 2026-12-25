/** Steps of AsyncClient and AsyncServer over WebSocket, on one server */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AsyncClient, AsyncServer, TestScenario, testCase } from "testurio";
import { ANY_PORT, addressOf, assertPassed, emit, workerArgs } from "./worker.ts";

/** A group has four steps: a send with its hook, and a send with its wait */
const { cases, groups } = workerArgs<{ cases: number; groups: number }>();

const protocol = new WebSocketProtocol();
const server = new AsyncServer("server", { protocol, listenAddress: ANY_PORT });
const clients = Array.from({ length: cases }, (_, id) => {
	return new AsyncClient(`client ${id}`, { protocol, targetAddress: addressOf(server) });
});
const testCases = clients.map((client, id) =>
	testCase(`case ${id}`, (test) => {
		const [api, mock] = [test.use(client), test.use(server)];
		api.connect();
		for (let i = 0; i < groups; i++) {
			const [hooked, awaited] = [`hooked ${id}-${i}`, `awaited ${id}-${i}`];
			api.sendMessage(hooked, { i });
			mock.onMessage(hooked).assert((message) => Object(message).i === i);
			api.sendMessage(awaited, { i });
			mock.waitMessage(awaited, { matcher: (message) => Object(message).i === i }).timeout(5000);
		}
	})
);

const start = performance.now();
const result = await new TestScenario({ name: "messages", components: [server, ...clients] }).run(...testCases);
const ms = performance.now() - start;
assertPassed(result);
emit({ ms, usPerStep: (ms * 1000) / (cases * groups * 4) });
