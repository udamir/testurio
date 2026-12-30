/**
 * A component removes its data when it stops, and needs the server of globalSetup for it. SLOW: how long this takes (ms),
 * or "forever". HANGS: a step waits for Ctrl+C. LIFETIME: "scenario" keeps nothing.
 */

import { setTimeout as delay } from "node:timers/promises";
import { scenarioTest } from "@testurio/vitest";
import { DataSource } from "testurio";
import { createFakeAdapter } from "../../../mocks/fakeDSAdapter";
import { record } from "../record";

const { DATA_PORT, SLOW = "0", HANGS, LIFETIME } = process.env;

const forever = () => new Promise<void>(() => {});

async function dispose(): Promise<void> {
	record("stopping");
	await (SLOW === "forever" ? forever() : delay(Number(SLOW)));
	await fetch(`http://127.0.0.1:${DATA_PORT}`, { method: "DELETE" });
}

const db = new DataSource("db", {
	adapter: Object.assign(createFakeAdapter({}), { dispose }),
	lifetime: LIFETIME === "scenario" ? "scenario" : "run",
});
const test = scenarioTest({ components: [db] });

test("Writes data", (t) => {
	t.use(db).exec("write", async () => {
		record("step");
		if (HANGS) await forever();
	});
});
