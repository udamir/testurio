/** What stays in the process of the tests */

import { scenarioTest } from "@testurio/vitest";
import { afterEach, describe } from "vitest";
import { record, service } from "../lib";

describe("Artifacts", () => {
	const s = service("artifacts");
	const test = scenarioTest({ components: s.components });
	afterEach(({ task }) => record(`kept ${task.artifacts.length}`));
	test("Passes", s.work("one"));
});
