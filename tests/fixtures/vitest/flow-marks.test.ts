import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Skipped member", () => {
	const s = service("skipped");
	const test = scenarioTest({ components: s.components });
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test.skip("Log in", s.work("skipped log in"));
		test("Pay", s.work("skipped pay"));
	});
	test.describe
		.skip("Refund", { stopOnFailure: true }, () => {
			test("Ask", s.work("skipped ask"));
		});
});

describe("Not declared", () => {
	const s = service("undeclared");
	const test = scenarioTest({ components: s.components });
	test.describe("Checkout", { stopOnFailure: true }, () => {
		// @ts-expect-error - an async function is not allowed
		test("Log in", async () => {});
		test("Pay", s.work("undeclared pay"));
	});
});
