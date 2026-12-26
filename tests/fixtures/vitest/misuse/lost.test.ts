import { scenarioTest } from "@testurio/vitest";
import { TestRunner } from "vitest";
import { service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
test("Good", s.work("good"));

// Ends after Vitest has collected the tests of the file, but before it is ready
const { file } = TestRunner.getCurrentSuite();
let duration: number | undefined;
Object.defineProperty(file, "collectDuration", {
	get: () => duration,
	set: (value: number) => {
		test("Lost", s.work("lost"));
		duration = value;
	},
});
