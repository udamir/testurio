import { scenarioTest } from "@testurio/vitest";
import { afterEach, aroundEach, beforeEach, describe, expect, onTestFinished } from "vitest";
import { service } from "./lib";

/** Members that pass for testurio, while Vitest fails or skips their first try */
const first = (action: () => void) => {
	let calls = 0;
	return () => {
		if (calls++ === 0) action();
	};
};
const fail = (text: string) =>
	first(() => {
		throw new Error(text);
	});

describe("beforeEach", () => {
	const s = service("before");
	const test = scenarioTest({ components: s.components });
	beforeEach(fail("in beforeEach"));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("A", s.work("before A"));
		test("B", s.work("before B"));
		test("C", s.work("before C"));
	});
});

describe("afterEach", () => {
	const s = service("after");
	const test = scenarioTest({ components: s.components });
	afterEach(fail("in afterEach"));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("A", s.work("after A"));
		test("B", s.work("after B"));
		test("C", s.work("after C"));
	});
});

describe("onTestFinished", () => {
	const s = service("finished");
	const test = scenarioTest({ components: s.components });
	beforeEach(first(() => onTestFinished(fail("in onTestFinished"))));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("A", s.work("finished A"));
		test("B", s.work("finished B"));
		test("C", s.work("finished C"));
	});
});

describe("aroundEach", () => {
	const s = service("around");
	const test = scenarioTest({ components: s.components });
	const cleanup = fail("in aroundEach");
	aroundEach(async (runTest) => {
		await runTest();
		cleanup();
	});
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("A", s.work("around A"));
		test("B", s.work("around B"));
		test("C", s.work("around C"));
	});
});

describe("expect.soft", () => {
	const s = service("soft");
	const test = scenarioTest({ components: s.components });
	const check = first(() => expect.soft(1).toBe(2));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("A", (t) => {
			s.work("soft A")(t);
			t.use(s.client)
				.onResponse("work")
				.assert("is soft", () => check());
		});
		test("B", s.work("soft B"));
		test("C", s.work("soft C"));
	});
});

describe("skip", () => {
	const s = service("skip");
	const test = scenarioTest({ components: s.components });
	let calls = 0;
	beforeEach(({ skip }) => skip(calls++ === 0, "not today"));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("A", s.work("skip A"));
		test("B", s.work("skip B"));
	});
});
