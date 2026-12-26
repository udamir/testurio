/** Equal titles in one file. The first test of each pair fails */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

for (const version of ["v1", "v2"]) {
	describe(version, () => {
		describe("Users", () => {
			const s = service(`users ${version}`);
			const test = scenarioTest({ components: s.components });
			test("Get user", s.work("one", { fails: () => version === "v1" }));
		});
		describe(`Shop ${version}`, () => {
			const s = service(`shop ${version}`);
			const test = scenarioTest({ name: "Shop", components: s.components });
			test("Order", s.work("one", { fails: () => version === "v1" }));
		});
	});
	describe("Twice", () => {
		const s = service(`twice ${version}`);
		const test = scenarioTest({ components: s.components });
		test("Pay", s.work("one", { fails: () => version === "v1" }));
		test(`Pay ${version}`, s.work("two"));
	});
}
