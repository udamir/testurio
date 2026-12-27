import { scenarioTests } from "@testurio/vitest";
import { scenario, testCase } from "testurio";
import { describe } from "vitest";
import { meet, service } from "./lib";

const s = service("groups");
const during = () => meet("groups", 2);
const one = testCase("one", s.work("one", { during }));
const two = testCase("two", s.work("two", { fails: () => true }));
const three = testCase("three", s.work("three"));
const four = testCase("four", s.work("four", { during }));
const five = testCase("five", s.work("five"));

describe("Groups", () => {
	scenarioTests(
		scenario({ name: "Groups", components: s.components }),
		[
			[one, two, three],
			[four, five],
		],
		{ concurrent: true, stopOnFailure: true }
	);
});
