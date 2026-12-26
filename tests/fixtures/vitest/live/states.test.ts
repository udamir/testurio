/** Every way in which a test case can end */

import { scenarioTest } from "@testurio/vitest";
import { beforeAll, describe, it } from "vitest";
import { failing, service } from "../lib";
import { pause } from "./pause";

const WORK = { method: "POST", path: "/work" } as const;

describe("Orders", () => {
	const s = service("orders");
	const test = scenarioTest({ components: s.components });
	const during = pause(400);

	test("Pay an order", s.work("pay", { during }));
	test("Check an order", (t) => {
		s.work("check", { during, fails: () => true })(t);
		t.use(s.client).request("work", { ...WORK, body: { label: "late" } });
	});
	test("Read an order", (t) => {
		t.use(s.client).request("work", { ...WORK, body: { label: "read" } });
		t.use(s.server)
			.onRequest("work", WORK)
			.mockResponse(async ({ body }) => {
				await during();
				return { code: 200, body };
			});
		t.use(s.client)
			.onResponse("work")
			.assert("has a total", () => {
				throw new TypeError("total is not a number");
			});
	});
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("Log in", s.work("log in", { fails: () => true }));
		test("Buy", s.work("buy"));
	});
	test("Cancel an order", (t) => {
		s.work("cancel", { during })(t);
		t.use(s.server)
			.onRequest("work", { ...WORK, matcher: () => false })
			.mockResponse(({ body }) => ({ code: 200, body }));
	});
	test.skip("Not ready", s.work("not ready"));
});

describe("Retry", () => {
	const s = service("retry");
	const test = scenarioTest({ components: s.components });
	test("Second try", s.work("again", { during: pause(400), fails: failing(1) }));
});

describe("Ordinary", () => {
	beforeAll(pause(300));
	it("without steps", { timeout: 5000 }, pause(400));
	it.todo("not written");
});
