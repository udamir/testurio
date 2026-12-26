/** Equal names in one scenario: in its groups, and twice in one group. CONCURRENT=1: the first ones end last. MORE=1: other tests before them */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

const concurrent = process.env.CONCURRENT === "1";
const first = {
	fails: () => true,
	during: () => new Promise((resolve) => setTimeout(resolve, concurrent ? 100 : 0)),
};

describe("Users", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components, concurrent });
	if (process.env.MORE) test.describe("New", () => test("Get user", s.work("new")));
	test("Get user", s.work("plain"));
	test.describe("Admin", { concurrent }, () => test("Get user", s.work("admin", first)));
	test.describe("Guest", { concurrent }, () => test("Get user", s.work("guest")));
	describe("Outer", () => {
		describe("Inner", () => {
			test("Pay", s.work("first", first));
			test("Pay", s.work("second"));
		});
	});
});
