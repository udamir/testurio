/**
 * scenarioTest() of @testurio/vitest: names, start and stop of a scenario in a real run of Vitest.
 */

import { describe, expect, it } from "vitest";
import { runVitest } from "../helpers/run-vitest";

describe("scenarioTest", { timeout: 60_000 }, () => {
	it("T-11: gives each test case a test, and starts and stops each scenario once", async () => {
		const run = await runVitest(["basic.test.ts"]);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual([
			"At the top",
			"plain",
			"Users > Get user",
			"Users > Create user",
			"Orders > Create order",
		]);
		expect(run.named("skipped")).toEqual(["Orders > Not ready"]);
		expect(run.events).toEqual([
			...["init top", "start top", "begin at the top", "end at the top"],
			...["start users", "begin get user", "end get user", "begin create user", "end create user", "stop users"],
			...["start orders", "begin create order", "end create order", "stop orders"],
			...["cleanup top", "stop top"],
		]);
	});

	it("T-12: runs nothing when the tests are only listed", async () => {
		const run = await runVitest(["list", "basic.test.ts"]);

		expect(run.exitCode).toBe(0);
		expect(run.output).toContain("Users > Get user");
		expect(run.events).toEqual([]);
	});

	it.each([
		["a filter for an ordinary test", ["basic.test.ts", "-t", "plain"], ["plain"], []],
		["a filter for a skipped test", ["basic.test.ts", "-t", "Not ready"], [], []],
		[
			"a filter for one scenario",
			["basic.test.ts", "-t", "Users"],
			["Users > Get user", "Users > Create user"],
			["users"],
		],
		["only", ["only.test.ts"], ["Users > Create user"], ["users"]],
	])("T-13: starts no scenario without a test: %s", async (_, args, passed, started) => {
		const run = await runVitest(args);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(passed);
		expect(run.only("start", "stop")).toEqual(started.flatMap((name) => [`start ${name}`, `stop ${name}`]));
	});

	it("T-14, T-16: a failed start fails each test, stops what has started and leaves other scenarios alone", async () => {
		const run = await runVitest(["start.test.ts"]);

		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toEqual(["Healthy > Get user"]);
		const inUse = ["First", "Second", "Flow > Third", "Flow > Fourth"].map((name) => `Port in use > ${name}`);
		for (const name of inUse) {
			expect(run.tests.get(name)).toMatchObject({
				status: "failed",
				errors: [expect.stringMatching(/^TransportError: Server "blocked" could not start on 127\.0\.0\.1:\d+/)],
			});
		}
		expect(run.only("start", "stop")).toEqual(["start good", "stop good", "start healthy", "stop healthy"]);
		expect(run.events).not.toContain("begin first");

		const special = 'Names with "quotes" & (brackets) > $1';
		expect(run.tests.get(`${special} > Get user`)?.errors[0]).toContain(`init() of scenario "${special}" failed`);
		expect(run.tests.get("With a name > Get user")?.errors[0]).toContain('init() of scenario "Own name" failed');
	});

	it("T-14: a failed start names the line of scenarioTest()", async () => {
		const run = await runVitest(["start-file.test.ts"]);
		expect(run.tests.get("Get user")?.errors[0]).toMatch(/start-file\.test\.ts:5:\d+$/);
		expect(run.output).not.toContain("Failed Suites");
	});

	it("T-16: at the level of the file its name is that of the scenario", async () => {
		const run = await runVitest(["start-file.test.ts"]);
		expect(run.tests.get("Get user")?.errors[0]).toContain('init() of scenario "start-file.test.ts" failed');
	});

	it("T-15: a failed stop fails the describe(), and its tests stay passed", async () => {
		const run = await runVitest(["stop.test.ts"]);

		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toEqual(["Step of stop() > Get user", "Component > Create order"]);
		expect(run.output).toContain("Failed Suites 2");
		expect(run.output).toContain('stop() of scenario "Step of stop()" failed in onResponse("work")');
		expect(run.output).toContain('Server "orders server" did not stop cleanly: the port stays open.');
		expect(run.only("stop")).toEqual(["stop users", "stop orders"]);
	});

	it("T-41: a retry runs only the test case again, also beside others", async () => {
		const run = await runVitest(["retry.test.ts", "--retry=2"]);

		expect(run.exitCode).toBe(1);
		expect(run.named("passed").sort()).toEqual(["Users > Always", "Users > Third try"]);
		expect(run.named("failed")).toEqual(["Users > Never"]);
		const count = (event: string) => run.events.filter((other) => other === event).length;
		expect(count("begin third try")).toBe(3);
		expect(count("begin never")).toBe(3);
		expect(count("begin always")).toBe(1);
		expect(run.only("init", "start", "stop")).toEqual(["init", "start users", "stop users"]);
	});
});

describe("Pools and projects", { timeout: 60_000 }, () => {
	const files = ["basic.test.ts", "order.test.ts", "flow.test.ts"];
	const kept = ["kept/a.test.ts", "kept/b.test.ts"];
	const oneProcess = ["--no-isolate", "--no-file-parallelism"];

	it("T-57: gives the same results in each pool", async () => {
		const [first, ...others] = await Promise.all(
			[["--pool=forks"], ["--pool=threads"], oneProcess, ["--pool=threads", ...oneProcess], ["--pool=vmForks"]].map(
				(options) => runVitest([...files, ...options], { env: { FAIL: "Order:9" } })
			)
		);
		expect(first.named("failed")).toEqual(["Shop > Checkout > Order"]);
		expect(first.named("passed")).toHaveLength(20);
		for (const other of others) {
			expect(other.exitCode).toBe(1);
			for (const status of ["failed", "passed", "skipped"]) {
				expect(other.named(status).sort()).toEqual(first.named(status).sort());
			}
			expect([...other.events].sort()).toEqual([...first.events].sort());
		}
	});

	it.each(["forks", "threads"])("T-57: keeps components in one process of the pool %s", async (pool) => {
		const run = await runVitest([...kept, ...oneProcess, `--pool=${pool}`]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toHaveLength(8);
		expect(run.events.filter((event) => event === "start run")).toHaveLength(1);
	});

	it("T-57, T-96: a project that shares its process works beside one that does not", async () => {
		const run = await runVitest([], { config: "projects.config.ts" });
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toHaveLength(17);
		expect(run.only("start", "stop").filter((event) => event.endsWith(" run"))).toEqual(["start run", "stop run"]);
	});
});
