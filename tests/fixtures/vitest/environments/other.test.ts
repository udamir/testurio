/** @vitest-environment node */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { proxy } from "../kept/components";

describe("other", () => {
	const test = scenarioTest({ components: proxy.components });
	test("proxy", proxy.work("other"));
});
