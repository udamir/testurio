/**
 * All steps are done and a check of a message still works when the run is cancelled. With CANCEL the check sends the
 * signal itself, because the test case waits only one second for it.
 */

import { setTimeout as delay } from "node:timers/promises";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { scenarioTest } from "@testurio/vitest";
import { AsyncClient, AsyncServer, DataSource, type TestCaseBuilder } from "testurio";
import { describe } from "vitest";
import { createFakeAdapter } from "../../../mocks/fakeDSAdapter";
import { record } from "../lib";

interface Chat {
	clientMessages: { hello: { name: string } };
	serverMessages: Record<never, never>;
}

describe("Users", () => {
	const listenAddress = { host: "127.0.0.1", port: 0 };
	const server = new AsyncServer("chat", { protocol: new WebSocketProtocol<Chat>(), listenAddress });
	const ann = new AsyncClient("ann", {
		protocol: new WebSocketProtocol<Chat>(),
		targetAddress: () => server.address ?? listenAddress,
	});
	const db = new DataSource("db", {
		adapter: Object.assign(createFakeAdapter({}), { dispose: async () => record("dispose") }),
	});
	const note = (event: string) => (test: TestCaseBuilder) => void test.use(db).exec(event, async () => record(event));
	const test = scenarioTest({ components: [server, ann, db], stopTimeout: 2000, stop: note("cleanup") });
	test("Says hello", (t) => {
		t.use(server)
			.onMessage("hello")
			.assert(async () => {
				await delay(200);
				if (process.env.CANCEL) process.kill(process.ppid, "SIGINT");
				record("in the check");
				await delay(60_000, undefined, { ref: false });
				return true;
			});
		t.use(ann).connect();
		t.use(ann).sendMessage("hello", { name: "ann" });
		t.use(db).exec("wait for the check", async () => {
			await delay(100);
			record("steps are done");
		});
	}).after(note("after"));
	test("Later", note("later"));
});
