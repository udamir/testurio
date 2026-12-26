/**
 * For tests/terminal: the variable HANGS names what waits forever.
 */

import { setTimeout as delay } from "node:timers/promises";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { scenarioTest } from "@testurio/vitest";
import { AsyncServer, DataSource, type TestCaseBuilder } from "testurio";
import { describe } from "vitest";
import { createFakeAdapter } from "../../../mocks/fakeDSAdapter";
import { record, service } from "../lib";

const { HANGS, PROXY_PORT, BACKEND_PORT, FAILING_STOP, SLOW_STOP } = process.env;

const forever = () => new Promise<void>(() => {});

/** Fails the test of the caller by its events when it comes too late */
async function reach(place: string): Promise<void> {
	record(place);
	if (HANGS === `busy ${place}`) for (;;);
	if (HANGS === place) await forever();
}

await reach("load");

const host = "127.0.0.1";
const proxy = new AsyncServer("proxy", {
	protocol: new WebSocketProtocol(),
	listenAddress: { host, port: Number(PROXY_PORT ?? 0) },
	targetAddress: { host, port: Number(BACKEND_PORT ?? 1) },
	lifetime: "run",
});
const { start, stop } = proxy;
proxy.start = async () => {
	await reach("starting proxy");
	await start.call(proxy);
	record("start proxy");
};
proxy.stop = async () => {
	await reach("stopping proxy");
	if (SLOW_STOP) {
		record("starting to stop");
		await delay(300);
	}
	await stop.call(proxy);
	record("stop proxy");
	if (FAILING_STOP) throw new Error("still in use");
};

describe("Users", () => {
	const own = service("own");
	const adapter = Object.assign(createFakeAdapter({}), {
		dispose: async () => record("dispose"),
	});
	const db = new DataSource("db", { adapter });
	const step = (place: string) => (test: TestCaseBuilder) => void test.use(db).exec(place, () => reach(place));
	const test = scenarioTest({
		components: [proxy, ...own.components, db],
		stopTimeout: 500,
		init: step("init"),
		stop: step("cleanup"),
	});
	test("Hangs", own.work("step", { during: () => reach("step") })).after(own.work("after"));
	test("Later", own.work("later"));
});
