/** One test case that waits, with 3 steps, and one that ends at once */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

describe("Orders", () => {
	const s = service("orders");
	const test = scenarioTest({ components: s.components });
	test("Find an order", s.work("find"));
	test("Pay an order", s.work("pay", { during: pause(Number(process.env.PAUSE ?? 1500)) }));
});
