import { scenarioTest } from "@testurio/vitest";
import type { TestCaseBuilder } from "testurio";
import { describe } from "vitest";
import { meet, service } from "./lib";

describe("Same route", () => {
	const s = service("route");
	const test = scenarioTest({ components: s.components, concurrent: true });
	const anyRequest = (label: string) => (t: TestCaseBuilder) => {
		t.use(s.client).request("work", { method: "POST", path: "/work", body: { label } });
		t.use(s.server)
			.onRequest("work", { method: "POST", path: "/work" })
			.mockResponse(async ({ body }) => {
				await meet("route", 2);
				return { code: 200, body };
			});
	};
	test("one", anyRequest("one"));
	test("two", anyRequest("two"));
});

const shared = service("shared");
for (const name of ["Left", "Right"]) {
	describe.concurrent(name, () => {
		const test = scenarioTest({ components: shared.components });
		test("uses it", shared.work(name));
	});
}
