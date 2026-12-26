import { scenarioTests } from "@testurio/vitest";
import { scenario, type TestReporter } from "testurio";
import { describe, expect, it } from "vitest";
import { logIn, order, pay, search, shop } from "./cases";
import { record } from "./lib";

const reporter: TestReporter = {
	name: "record",
	onStart: ({ name }) => record(`report start ${name}`),
	onTestCaseComplete: ({ name, status }) => record(`report ${name} ${status}`),
	onComplete: ({ passedTests }) => record(`report end ${passedTests}`),
};

const flat = scenario({ name: "Flat scenario", components: shop.components })
	.init(() => record("init"))
	.stop(() => record("cleanup"))
	.addReporter(reporter);

describe("Flat", () => {
	scenarioTests(flat, [logIn, order, order]);
});

it("runs again", async () => {
	const result = await flat.run(search);
	expect(result.passed).toBe(true);
});

describe("Lists", () => {
	scenarioTests(scenario({ name: "Lists", components: shop.components }), [[logIn, order, pay], search], {
		stopOnFailure: true,
	});
});
