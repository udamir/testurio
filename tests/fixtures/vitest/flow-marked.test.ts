import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Only the last", () => {
	const s = service("last");
	const test = scenarioTest({ components: s.components });
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("Log in", s.work("last log in"));
		test("Order", s.work("last order"));
		// biome-ignore lint/suspicious/noFocusedTests: the subject of the test
		test.only("Pay", s.work("last pay"));
	});
	test("After", s.work("last after"));
});

describe("Only the flow", () => {
	const s = service("flow");
	const test = scenarioTest({ components: s.components });
	test("Before", s.work("flow before"));
	test.describe
		// biome-ignore lint/suspicious/noFocusedTests: the subject of the test
		.only("Checkout", { stopOnFailure: true }, () => {
			test("Log in", s.work("flow log in"));
			test("Pay", s.work("flow pay"));
		});
});
