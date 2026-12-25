/**
 * A test case that runs out of time does not disturb those next to it.
 */

import { scenario, testCase } from "testurio";
import { expect, it } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";

it("T-SCN-32: parallel test cases keep their hooks and signals when one of them times out", async () => {
	const probe = new Probe("shared");
	const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
	const seen: string[] = [];
	// The middle one ends after 500 ms, while the others are in "during", from 300 to 600 ms
	const first = (name: string) => testCase(`${name} first`, (test) => test.use(probe).run("wait", () => wait(300)));
	const long = (name: string) =>
		testCase(name, (test) => {
			test.use(probe).on(`event of ${name}`, () => seen.push(`${name}: hook`));
			test.use(probe).run("during", async ({ signal }) => {
				await wait(300);
				seen.push(`${name}: aborted ${signal?.aborted}`);
			});
			test.use(probe).run("after", () => probe.receive(`event of ${name}`));
		});
	const middle = testCase("middle", (test) => {
		test.use(probe).on("event of middle");
		test.use(probe).run("hangs", () => new Promise(() => {}));
	});

	const result = await scenario({ name: "limited", components: [probe], timeout: 500 }).run(
		[first("a"), long("a")],
		middle,
		[first("b"), long("b")]
	);

	expect(errorOf(result, "a")).toBe("");
	expect(errorOf(result, "b")).toBe("");
	expect(errorOf(result, "middle")).toContain('It was in run "hangs"');
	expect(result.failedTests).toBe(1);
	expect(seen.toSorted()).toEqual(["a: aborted false", "a: hook", "b: aborted false", "b: hook"]);
	expectCleanEnd(probe);
});
