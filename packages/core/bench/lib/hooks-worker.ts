/** Choice of the hooks for a message, among many test cases with one hook each */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AsyncServer, HttpProtocol, Server } from "testurio";
import type { Dispatch, Step } from "testurio/internal";
import { ANY_PORT, emit, workerArgs } from "./worker.ts";

const { kind, count } = workerArgs<{ kind: "path" | "template" | "message"; count: number }>();

class HttpServer extends Server {
	choose(message: unknown): Dispatch {
		return this.dispatch(message);
	}
}
class MessageServer extends AsyncServer {
	choose(message: unknown): Dispatch {
		return this.dispatch(message);
	}
}

const isRoute = kind !== "message";
const server = isRoute
	? new HttpServer("server", { protocol: new HttpProtocol(), listenAddress: ANY_PORT })
	: new MessageServer("server", { protocol: new WebSocketProtocol(), listenAddress: ANY_PORT });
const pathOf = (i: number, id: string | number) => `/api/v1/op${i}${kind === "template" ? `/${id}` : ""}`;

const steps = Array.from(
	{ length: count },
	(_, i): Step => ({
		id: `step ${i}`,
		type: isRoute ? "onRequest" : "onMessage",
		component: server,
		params: { messageType: `op${i}`, options: isRoute ? { method: "GET", path: pathOf(i, "{id}") } : undefined },
		handlers: [],
		mode: "hook",
		testCaseId: `case ${i}`,
	})
);
function messageOf(i: number) {
	if (!isRoute) return { type: `op${i}`, payload: { i } };
	const request = { method: "GET", path: pathOf(i, 1), headers: {} };
	const operation = `GET ${request.path}`;
	return { type: operation, operation, payload: request, request };
}

const start = performance.now();
for (const step of steps) await server.registerHook(step);
const registered = performance.now();

let missed = 0;
function chooseHooks(messages: number): void {
	for (let k = 0; k < messages; k++) {
		if (server.choose(messageOf((k * 7919) % count)).hooks.length !== 1) missed++;
	}
}
const total = Math.min(20_000, 2e7 / count);
chooseHooks(1000);
const matchStart = performance.now();
chooseHooks(total);
const matched = performance.now();

for (const { testCaseId } of steps) await server.clearHooks(testCaseId);
const cleared = performance.now();

if (missed) throw new Error(`${missed} messages did not get their hook`);
emit({
	registerUs: ((registered - start) * 1000) / count,
	matchUs: ((matched - matchStart) * 1000) / total,
	clearUs: ((cleared - matched) * 1000) / count,
});
