/** The same scenario for each file, which waits until the run is stopped */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { record, service } from "../lib";

describe("Users", () => {
	const s = service("parallel");
	const test = scenarioTest({
		components: s.components,
		stopTimeout: 500,
		stop: () => record("cleanup"),
	});
	const forever = () => {
		record("step");
		return new Promise(() => {});
	};
	test("Hangs", s.work("hangs", { during: forever }));
});
