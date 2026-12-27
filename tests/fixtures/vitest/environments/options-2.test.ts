/**
 * @vitest-environment-options { "url":"http://localhost" }
 */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { proxy } from "../kept/components";

describe("same options", () => {
	const test = scenarioTest({ components: proxy.components });
	test("proxy", proxy.work("same options"));
});
