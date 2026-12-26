/** Many short test cases of 10 steps, for the cost of the live view */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

const { COUNT = 1000, PARALLEL } = process.env;

describe("Many", () => {
	const s = service("many");
	const test = scenarioTest({ components: s.components, concurrent: PARALLEL === "1" });
	for (let index = 1; index <= Number(COUNT); index++) {
		test(`Test case ${index}`, (t) => {
			for (const label of ["one", "two", "three"]) s.work(`${label} ${index}`)(t);
			t.use(s.client).request("work", { method: "POST", path: "/work", body: { label: `one ${index}` } });
		});
	}
});
