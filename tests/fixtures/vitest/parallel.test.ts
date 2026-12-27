import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { meet, service } from "./lib";

for (const name of ["Users", "Orders"]) {
	describe.concurrent(name, () => {
		const s = service(name);
		const test = scenarioTest({ components: s.components });
		test("one", s.work(`${name} one`, { during: () => meet("one", 2) }));
		test("two", s.work(`${name} two`, { during: () => meet("two", 2) }));
	});
}
