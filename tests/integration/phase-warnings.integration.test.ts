/**
 * T-34: what a component finds in init() and stop() is a warning of the run.
 */

import { TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { createWarning } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { type PhaseOptions, WarningBox } from "../helpers/file-box";

const found = (reason: string) => () => [
	createWarning("WARN_PAGE_ERROR", { owner: "Box", errorName: "Error", reason }),
];
const all: PhaseOptions = {
	atInitEnd: found("in init"),
	atCloseInit: found("after init"),
	atStopEnd: found("in stop"),
};

interface Phases {
	isBroken?: boolean;
	config?: Partial<TestScenarioConfig>;
}

function run(box: WarningBox, { isBroken, config }: Phases = {}) {
	return new TestScenario({ name: "phases", components: [box], ...config })
		.init((t) => {
			t.use(box).run("prepares", () => {
				if (isBroken) throw new Error("stuck");
			});
		})
		.stop((t) => {
			t.use(box).run("cleans");
		})
		.run(
			testCase("one", (t) => {
				t.use(box).run("works");
			})
		);
}

const reasons = ({ warnings }: Awaited<ReturnType<typeof run>>) => warnings.map(({ details }) => details.reason);

describe("T-34: warnings of init() and stop()", () => {
	it("are those of the run, in their order", async () => {
		const result = await run(new WarningBox("box", all));
		expect([result.passed, result.error, reasons(result)]).toEqual([
			true,
			undefined,
			["in init", "after init", "in stop"],
		]);
		expect(result.testCases[0].warnings).toEqual([]);
	});

	it("fail the run with failOnWarnings, but no test case", async () => {
		const result = await run(new WarningBox("box", all), { config: { failOnWarnings: true } });
		expect([result.passed, result.testCases[0].passed]).toEqual([false, true]);
		for (const reason of ["in init", "after init", "in stop"]) expect(result.error).toContain(reason);
	});

	it("are told when init() has failed", async () => {
		const result = await run(new WarningBox("box", all), { isBroken: true });
		expect(result.testCases[0].status).toBe("broken");
		expect(reasons(result)).toEqual(["in init", "after init", "in stop"]);
	});

	it.each([
		["fails", async () => Promise.reject(new Error("no idea")), "no idea"],
		["never answers", () => new Promise<never>(() => {}), "no answer within 100 ms"],
	])("a component that %s at the end of stop() is a warning too", async (_, atStopEnd, reason) => {
		const result = await run(new WarningBox("box", { atStopEnd }), { config: { stopTimeout: 100 } });
		expect(result.passed).toBe(true);
		expect(result.warnings.map(({ message }) => message)).toEqual([
			expect.stringContaining(`failed in stopEnded(): ${reason}`),
		]);
	});

	it("nobody is asked after a cancel, and a component without a warning gives none", async () => {
		const quiet = new WarningBox();
		expect((await run(quiet)).warnings).toEqual([]);
		expect(quiet.log).toEqual(["box started", "prepares", "works", "cleans", "stopEnded", "box stopped"]);

		const box = new WarningBox("box", all);
		const session = new TestScenario({ name: "phases", components: [box] })
			.stop((t) => {
				t.use(box).run("cleans");
			})
			.session();
		await session.start();
		session.cancel();
		await session.stop();
		expect(box.log).toEqual(["box started", "cleans", "box stopped"]);
	});
});
