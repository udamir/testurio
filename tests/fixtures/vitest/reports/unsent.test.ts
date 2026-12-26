/** Runs with unsent.config.ts */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { during } from "./during";

describe("Unsent", () => {
	const s = service("unsent");
	const test = scenarioTest({ components: s.components });
	test("Passes", (t) => {
		s.work("one", { during })(t);
		t.use(s.server)
			.onRequest("work", { method: "POST", path: "/work", matcher: () => false })
			.mockResponse(({ body }) => ({ code: 200, body }));
	});
	test("Fails", s.work("two", { during, fails: () => true }));
});
