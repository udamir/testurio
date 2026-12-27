/** Warnings in tests that pass, in a test with tries, and of a scenario */

import { scenarioTest } from "@testurio/vitest";
import type { TestCaseBuilder } from "testurio";
import { describe } from "vitest";
import { failing, service } from "../lib";

const unusedMock = (s: ReturnType<typeof service>, name: string) => (t: TestCaseBuilder) => {
	t.use(s.server)
		.onRequest("work", { method: "POST", path: "/work", matcher: ({ body }) => body.label === name })
		.mockResponse(({ body }) => ({ code: 200, body }));
};

describe("Tests", () => {
	const s = service("tests");
	const test = scenarioTest({ components: s.components });
	test("Unused mock", (t) => {
		s.work("used")(t);
		unusedMock(s, "nobody")(t);
	});
	const fails = failing(1);
	test("Second try", (t) => {
		// Before the check, so that both tries have the warning
		unusedMock(s, "nobody")(t);
		s.work("tried", { fails })(t);
	});
	test("Fine", s.work("fine"));
});

describe("Hook of init()", () => {
	const s = service("init");
	const test = scenarioTest({ components: s.components, init: unusedMock(s, "nobody") });
	test("Fine", s.work("fine"));
});

describe("Strict hook of init()", () => {
	const s = service("strict");
	const test = scenarioTest({ components: s.components, init: unusedMock(s, "nobody"), failOnWarnings: true });
	test("Fine", s.work("fine"));
});
