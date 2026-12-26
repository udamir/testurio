/**
 * The lines of the live view.
 */

import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";
import { describe, expect, it } from "vitest";
import { type RenderOptions, renderLive } from "../../packages/vitest/src/live/render";
import { LiveState, type StepLine } from "../../packages/vitest/src/live/state";

const NOW = 100_000;

const render = (state: LiveState, options: Partial<RenderOptions> = {}) =>
	renderLive(state, { rows: 24, columns: 80, now: NOW, frame: 0, color: false, ...options });

type StepTuple = [text: string, status: StepLine["status"], time: number];

interface TestOptions {
	title?: string;
	time?: number;
	attempt?: number;
	repeats?: boolean;
	steps?: StepTuple[];
}

function add(state: LiveState, { title = "Orders > Pay", time = 3100, attempt = 1, repeats, steps = [] }: TestOptions) {
	const id = `test ${state.tests.size}`;
	state.testStarted(id, { title, repeats }, NOW - time);
	state.stepsChanged(
		id,
		attempt,
		steps.map(([description, status, duration], index) => {
			const isRunning = status === "running";
			return {
				stepNumber: index + 1,
				type: "waitEvent",
				description,
				status: isRunning ? undefined : status,
				duration: isRunning ? undefined : duration,
				startTime: NOW - (isRunning ? duration : 0),
			};
		})
	);
}

function stateOf(...tests: TestOptions[]): LiveState {
	const state = new LiveState();
	for (const test of tests) add(state, test);
	return state;
}

const passed = (count: number): StepTuple[] =>
	Array.from({ length: count }, (_, index) => [`Step ${index + 1}`, "passed", 12]);

describe("renderLive", () => {
	it("T-101: a test without steps, and one with an ended and a running step", () => {
		const state = stateOf(
			{ title: "Orders > Pay an order" },
			{
				title: "Orders > Cancel an order",
				time: 400,
				steps: [
					["Request createOrder", "passed", 12],
					['waitEvent "paid" on "events"', "running", 300],
				],
			}
		);
		expect(render(state)).toEqual([
			" ⠋ Orders > Pay an order  3.1s",
			" ⠋ Orders > Cancel an order  0.4s",
			"     ✓ 1 Request createOrder  12ms",
			'     → 2 waitEvent "paid" on "events"  0.3s',
		]);
		expect(render(state, { frame: 11 })[0]).toBe(" ⠙ Orders > Pay an order  3.1s");
	});

	it("T-101: at most 5 steps, with the number of the others", () => {
		const lines = render(stateOf({ steps: [...passed(11), ["Wait", "running", 1500]] }));
		expect(lines).toEqual([
			" ⠋ Orders > Pay  3.1s",
			"     … 7 steps",
			"     ✓ 8 Step 8  12ms",
			"     ✓ 9 Step 9  12ms",
			"     ✓ 10 Step 10  12ms",
			"     ✓ 11 Step 11  12ms",
			"     → 12 Wait  1.5s",
		]);
	});

	it("T-101: the running step is there also when later ones have ended", () => {
		const lines = render(stateOf({ steps: [["Wait", "running", 1500], ...passed(6)] }));
		expect(lines.slice(1, 4)).toEqual(["     … 2 steps", "     → 1 Wait  1.5s", "     ✓ 4 Step 3  12ms"]);
		expect(lines).toHaveLength(7);
	});

	it("T-101: one step is left out", () => {
		expect(render(stateOf({ steps: passed(6) }))[1]).toBe("     … 1 step");
	});

	it("T-101: long steps have seconds", () => {
		expect(render(stateOf({ steps: [["Wait", "passed", 61_234]] }))[1]).toBe("     ✓ 1 Wait  61.2s");
	});

	it("T-102: start and stop of components, a later try, the oldest first", () => {
		const state = stateOf({ title: "without steps", time: 100 }, { time: 2000, attempt: 2 });
		add(state, { title: "Orders > Again", time: 1000, attempt: 3, repeats: true });
		state.hookStarted("one", { title: "Users", action: "starting components" }, NOW - 2300);
		state.hookStarted("two", { title: "Shop", action: "stopping components" }, NOW - 800);
		state.fileQueued("file", "tests/orders.test.ts");
		expect(render(state)).toEqual([
			" ⠋ Users  starting components  2.3s",
			" ⠋ Orders > Pay (retry x1)  2.0s",
			" ⠋ Orders > Again (repeat x2)  1.0s",
			" ⠋ Shop  stopping components  0.8s",
			" ⠋ without steps  0.1s",
		]);
	});

	it("T-102: files that load, only when nothing runs", () => {
		const state = new LiveState();
		expect(render(state)).toEqual([]);
		state.fileQueued("one", "tests/orders.test.ts");
		state.fileQueued("two", "tests/users.test.ts");
		expect(render(state)).toEqual([" ⠋ tests/orders.test.ts", " ⠋ tests/users.test.ts"]);
	});

	describe("T-103: height", () => {
		const many = (count: number) =>
			stateOf(
				...Array.from({ length: count }, (_, index) => ({
					title: `Test ${index + 1}`,
					time: 1000 - index,
					steps: [...passed(1), ["Wait", "running", 100] satisfies StepTuple],
				}))
			);

		it.each([
			// In 5 rows one is cut to its current step, in 14 rows 3 and in 50 rows 15 have room
			[5, 0, 0, 0],
			[5, 1, 3, 0],
			[5, 5, 3, 4],
			[5, 200, 3, 199],
			[14, 0, 0, 0],
			[14, 1, 3, 0],
			[14, 4, 12, 0],
			[14, 5, 10, 2],
			[14, 200, 10, 197],
			[50, 5, 15, 0],
			[50, 16, 48, 0],
			[50, 200, 46, 185],
		])("%i rows, %i tests: %i lines, +%i more", (rows, count, height, more) => {
			const lines = render(many(count), { rows });
			expect(lines).toHaveLength(height);
			expect(lines.length).toBeLessThanOrEqual(rows - 2);
			expect(lines.at(-1)?.match(/^ \+(\d+) more$/)?.[1]).toBe(more ? `${more}` : undefined);
			const names = lines.filter((line) => line.includes("Test"));
			expect(names).toHaveLength(count - more);
			names.forEach((line, index) => {
				expect(line).toContain(`Test ${index + 1} `);
			});
		});

		it("an entry that is higher than the window keeps its name and its current step", () => {
			const long = { steps: [...passed(9), ["Wait", "running", 100] satisfies StepTuple] };
			expect(render(stateOf(long), { rows: 8 })).toEqual([" ⠋ Orders > Pay  3.1s", "     → 10 Wait  0.1s"]);
			expect(render(stateOf(long, { title: "Other" }), { rows: 9 })).toEqual([
				" ⠋ Orders > Pay  3.1s",
				"     → 10 Wait  0.1s",
				" ⠋ Other  3.1s",
			]);
		});
	});

	describe("T-104: width", () => {
		const NAMES = [
			"Orders of the shop > Pay an order that has a voucher and two addresses",
			"注文 > 注文の支払いとキャンセルを同時に行う場合のテスト",
			"Orders > Pay 👨‍👩‍👧‍👦 with 💳 and a family card in the shop 🛫",
			"Orders > \u001b[31mred\u001b[0m\u001b[2J and\r\ntwo\tlines \u0007\u009b2J",
		];

		it.each([30, 31, 45, 200])("%i columns", (columns) => {
			const state = stateOf(
				...NAMES.map((title, index) => ({
					title,
					attempt: index + 1,
					steps: [
						[title, "passed", 12],
						[title, "running", 61_000],
					] satisfies StepTuple[],
				}))
			);
			NAMES.forEach((title, index) => {
				state.hookStarted(`${index}`, { title, action: "starting components" }, NOW - 2300);
			});
			const lines = render(state, { columns, rows: 50 });
			expect(lines).toHaveLength(16);
			for (const line of lines) {
				expect(stringWidth(line), line).toBeLessThanOrEqual(columns - 1);
				expect(line).toMatch(/ {2}(\d+\.\ds|12ms)$/);
				expect(line).not.toMatch(/\p{Cc}/u);
				expect(line).not.toMatch(/\[31m|2J/);
			}
			// Colours do not count
			expect(render(state, { columns, rows: 50, color: true }).map(stripVTControlCharacters)).toEqual(lines);
		});

		it("cuts a name at its front and a step at its end", () => {
			const state = stateOf({ title: NAMES[0], steps: [[NAMES[0], "running", 100]] });
			state.hookStarted("hook", { title: "Orders of the shop", action: "starting components" }, NOW);
			expect(render(state, { columns: 40 })).toEqual([
				" ⠋ …s a voucher and two addresses  3.1s",
				"     → 1 Orders of the shop > Pa…  0.1s",
				" ⠋ …the shop  starting components  0.0s",
			]);
			// No room for the name
			expect(render(state, { columns: 30 }).at(-1)).toBe(" ⠋ starting components  0.0s");
		});

		it("hides secrets in names and steps", () => {
			const text = "log in with password=s3cret-value";
			const state = stateOf({ title: text, steps: [[text, "running", 1]] });
			state.hookStarted("hook", { title: text, action: "starting components" }, NOW);
			const lines = render(state).join("\n");
			expect(lines).not.toContain("s3cret");
			expect(lines.match(/password=\*{3}/g)).toHaveLength(3);
		});
	});

	it.each([
		[4, 80, " ⠋ 4 running  3.1s"],
		[24, 20, " ⠋ 4 running  3.1s"],
		[2, 12, " ⠋ 4…  3.1s"],
	])("T-105: %i rows and %i columns have one line", (rows, columns, line) => {
		const state = stateOf({}, { time: 5 }, { time: 5, steps: passed(3) });
		state.hookStarted("hook", { title: "Users", action: "starting components" }, NOW - 1);
		expect(render(state, { rows, columns })).toEqual([line]);
	});

	it("T-105: one line for files, none when nothing runs", () => {
		const state = new LiveState();
		expect(render(state, { rows: 4 })).toEqual([]);
		state.fileQueued("one", "tests/orders.test.ts");
		expect(render(state, { rows: 4 })).toEqual([" ⠋ 1 loading"]);
	});

	it("T-106: each status has a sign of its own, and codes only with colours", () => {
		const statuses = ["passed", "failed", "broken", "skipped", "running"] as const;
		const state = stateOf({ steps: statuses.map((status) => ["Step", status, 1]) });
		const lines = render(state);
		expect(lines.slice(1).map((line) => line.trim()[0])).toEqual(["✓", "✗", "!", "↓", "→"]);
		expect(lines.join("")).toBe(stripVTControlCharacters(lines.join("")));

		const colored = render(state, { color: true });
		const codeOf = (line: string) => line.split("\u001b[")[1]?.split("m")[0];
		// Green, red, yellow, dimmed, cyan
		expect(colored.slice(1).map(codeOf)).toEqual(["32", "31", "33", "2", "36"]);
		expect(colored[0]).toContain("\u001b[2m  3.1s\u001b[22m");
	});
});
