import { setTimeout as delay } from "node:timers/promises";
import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

for (const timeout of [undefined, 300]) {
	describe(timeout ? "Own limit" : "No limit", () => {
		const s = service(`${timeout}`);
		const test = scenarioTest({ components: s.components, timeout });
		test("Takes 600 ms", s.work("slow", { during: () => delay(600) }));
	});
}
