/**
 * What a run does with the adapters of its components.
 */

import { DataSource, type DataSourceAdapter, Publisher, Subscriber, scenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** An adapter of a message queue that notes its dispose() */
function queue(log: string[], name: string, components: () => Array<{ getState(): string }> = () => []) {
	return Object.assign(createFakeMQAdapter(), {
		dispose: async () => {
			log.push(`${name} disposed when ${components().map((component) => component.getState())}`);
		},
	});
}

describe("dispose()", () => {
	it("T-MQ-06: is called once for each adapter, after all of its components have stopped", async () => {
		const log: string[] = [];
		const adapter = queue(log, "shared", () => [publisher, subscriber]);
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const own = queue(log, "own", () => [other]);
		const other = new Publisher("other", { adapter: own });

		const result = await scenario({ name: "s", components: [publisher, subscriber, other] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish("topic", { n: 1 });
				test.use(subscriber).waitMessage("topic");
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(log.sort()).toEqual(["own disposed when stopped", "shared disposed when stopped,stopped"]);
	});

	it("T-MQ-06: is called by the last of the scenarios that share an adapter of a message queue", async () => {
		const log: string[] = [];
		const adapter = queue(log, "shared", () => components);
		const components = [new Publisher("a", { adapter }), new Publisher("b", { adapter })];
		const run = (index: number, ms: number) =>
			scenario({ name: `s${index}`, components: [components[index]] }).run(
				testCase("t", (test) => test.use(new Probe("p")).run("work", () => wait(ms)))
			);

		const results = await Promise.all([run(0, 10), run(1, 60)]);

		expect(results.map(({ passed }) => passed)).toEqual([true, true]);
		expect(log).toEqual(["shared disposed when stopped,stopped"]);
	});

	it("T-MQ-06: another adapter cannot be shared by scenarios that run at the same time", async () => {
		const adapter = createFakeAdapter();
		const run = (name: string) =>
			scenario({ name, components: [new DataSource("db", { adapter })] }).run(
				testCase("t", (test) => test.use(new Probe("p")).run("work", () => wait(20)))
			);

		const [first, second] = await Promise.all([run("a"), run("b")]);

		expect(first.passed, first.error).toBe(true);
		expect(second.testCases[0].failure?.code).toBe("ERR_COMPONENT_IN_USE");
		expect((await run("c")).passed).toBe(true);
	});
});

describe("an adapter of the user", () => {
	const run = async (change: Partial<DataSourceAdapter<unknown>>) => {
		const db = new DataSource("db", { adapter: Object.assign(createFakeAdapter<unknown>({}), change) });
		let client: unknown = "not called";
		const result = await scenario({ name: "s", components: [db] }).run(
			testCase("t", (test) => {
				test.use(db).exec("read", async (given) => {
					client = given;
				});
			})
		);
		expectCleanEnd(db.getState() === "error" ? { name: "db", getState: () => "stopped" } : db);
		return { result, client };
	};

	it("T-USE-73: that fails or lacks a method gives an error with the component", async () => {
		const start = await run({ init: () => Promise.reject(new Error("no route")) });
		expect(start.result.testCases[0].failure?.code).toBe("ERR_COMPONENT_START");
		expect(start.result.error).toMatch(/^DataSource "db" could not start: no route\./);

		const stop = await run({
			dispose: () => {
				throw new Error("still open");
			},
		});
		expect(stop.result.passed).toBe(false);
		expect(stop.result.error).toMatch(/^DataSource "db" did not stop cleanly: still open\./);

		const empty = await run({ getClient: () => undefined });
		expect(empty.client).toBeUndefined();
		expect(empty.result.passed, errorOf(empty.result)).toBe(true);
	});

	it("T-USE-73: without dispose() is refused by name of the method", async () => {
		await expect(run({ dispose: undefined })).rejects.toMatchObject({ code: "ERR_INVALID_OPTION" });
	});
});
