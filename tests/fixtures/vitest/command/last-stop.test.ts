/** The variable LAST_STOP names what goes wrong while the kept component stops */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

const kept = service("kept", { lifetime: "run" });
const { stop } = kept.server;
kept.server.stop = async () => {
	if (process.env.LAST_STOP === "killed") process.kill(process.pid, "SIGKILL");
	if (process.env.LAST_STOP === "rejected") void Promise.reject(new Error("Nobody waits for this"));
	if (process.env.LAST_STOP === "thrown") process.nextTick(() => Promise.reject("Not even an error"));
	await stop.call(kept.server);
};

describe("Kept", () => {
	const test = scenarioTest({ components: kept.components });
	test("Work", kept.work("one"));
});
