/** Two equal files in one process, because of the kept component. The second one never ends to load. */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { record, service } from "../../lib";

const kept = service("kept", { lifetime: "run" });
let count = 0;

export async function declare(): Promise<void> {
	if (++count === 2) {
		record("load");
		await new Promise(() => {});
	}
	describe("Users", () => {
		const test = scenarioTest({ components: kept.components });
		test("Work", kept.work("one"));
	});
}
