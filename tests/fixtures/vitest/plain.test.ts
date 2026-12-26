import { scenarioTest } from "@testurio/vitest";
import { beforeAll, describe } from "vitest";
import { meet, record, service } from "./lib";

describe.concurrent("Sequence", () => {
	const s = service("sequence");
	const test = scenarioTest({ components: s.components });
	describe("One", () => {
		beforeAll(() => record("own hook"));
		test("a", s.work("a"));
		describe("Inner", () => {
			test("b", s.work("b"));
		});
	});
	describe("Two", () => {
		test("c", s.work("c"));
		test.describe("Flow", { stopOnFailure: true }, () => {
			test("d", s.work("d"));
			test("e", s.work("e"));
		});
	});
	describe("Three", () => {
		test.describe("Only a flow", () => {
			test("f", s.work("f"));
		});
	});
});

describe("Together", () => {
	const s = service("together");
	const test = scenarioTest({ components: s.components, concurrent: true });
	const during = () => meet("together", 4);
	describe("One", () => {
		test("g", s.work("g", { during }));
		test("h", s.work("h", { during }));
	});
	describe("Two", () => {
		test("i", s.work("i", { during }));
	});
	describe("Three", () => {
		test.describe("Only a group", () => {
			test("k", s.work("k", { during }));
		});
	});
});
