import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Shop", () => {
	const s = service("shop");
	const test = scenarioTest({ components: s.components });
	for (const name of ["a", "b", "c", "d"]) test(name, s.work(name));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		for (const name of ["1", "2", "3", "4"]) test(name, s.work(name));
	});
});
