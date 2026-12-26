import { setTimeout as delay } from "node:timers/promises";
import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Limit of the scenario", () => {
	const s = service("limited");
	const test = scenarioTest({ components: s.components, timeout: 200 });
	test("Too slow", s.work("too slow", { during: () => delay(60_000, undefined, { ref: false }) }));
});

describe("No limit", () => {
	const s = service("free");
	const start = s.server.start;
	s.server.start = async () => {
		await delay(600);
		await start();
	};
	const test = scenarioTest({ components: s.components });
	test("Longer than the limits of Vitest", s.work("slow", { during: () => delay(600) }));
});
