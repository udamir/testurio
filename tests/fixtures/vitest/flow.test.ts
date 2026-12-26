import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, service } from "./lib";

/** For example FAIL="Log in:1,Pay:9": the first try of "Log in" fails, and nine tries of "Pay" */
const tries = new Map(
	(process.env.FAIL ?? "")
		.split(",")
		.filter(Boolean)
		.map((entry) => [entry.split(":")[0], failing(Number(entry.split(":")[1] ?? 99))])
);

describe("Shop", () => {
	const s = service("shop");
	const test = scenarioTest({ components: s.components, stop: s.work("cleanup") });
	const step = (name: string) => test(name, s.work(name, { fails: tries.get(name) }));

	test("Before", s.work("Before"));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		step("Log in");
		step("Order");
		step("Pay");
	});
	test.describe("Free", () => {
		step("One");
		step("Two");
	});
	test("After", s.work("After"));
});
