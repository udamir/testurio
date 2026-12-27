import { scenarioTest } from "@testurio/vitest";
import { expect, type TestCaseBuilder } from "testurio";
import { describe, it } from "vitest";
import { failing, service } from "../lib";

const WORK = { method: "POST", path: "/work" } as const;

describe("Users", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components });
	/** A short error: without the headers of the answer */
	const answers = (wanted: string, isFlaky = () => false) => {
		return (t: TestCaseBuilder) => {
			t.use(s.client).request("work", { ...WORK, body: { label: "one" } });
			t.use(s.server)
				.onRequest("work", WORK)
				.mockResponse(({ body }) => ({ code: 200, body }));
			const label = isFlaky() ? "two" : wanted;
			t.use(s.client)
				.onResponse("work")
				.assert((response) => expect(response.body.label).toBe(label));
		};
	};

	test("Passes", answers("one"));
	test("Second try", answers("one", failing(1)));
	test("Prints", (t) => {
		console.log("a line of the test");
		answers("one")(t);
	});
	test("Warns", (t) => {
		answers("one")(t);
		t.use(s.server)
			.onRequest("work", { ...WORK, matcher: () => false })
			.mockResponse(({ body }) => ({ code: 200, body }));
	});
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("Log in", answers("two"));
		test("Pay", answers("one"));
	});
	test.skip("Not ready", answers("one"));
});

it("plain", () => {});
