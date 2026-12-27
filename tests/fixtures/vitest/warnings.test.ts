import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

for (const failOnWarnings of [false, true]) {
	describe(failOnWarnings ? "Strict" : "Default", () => {
		const s = service(String(failOnWarnings));
		const test = scenarioTest({ components: s.components, failOnWarnings });
		test("Unused mock", (t) => {
			s.work("used")(t);
			t.use(s.server)
				.onRequest("work", { method: "POST", path: "/work", matcher: ({ body }) => body.label === "nobody" })
				.mockResponse(({ body }) => ({ code: 200, body }));
		});
	});
}
