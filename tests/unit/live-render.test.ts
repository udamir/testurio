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
	file?: string;
	project?: string;
	time?: number;
	attempt?: number;
	repeats?: boolean;
	steps?: StepTuple[];
}

function add(
	state: LiveState,
	{ title = "Orders > Pay", file, project, time = 3100, attempt = 1, repeats, steps = [] }: TestOptions
) {
	const id = `test ${state.tests.size}`;
	state.testStarted(id, { title, file, project, repeats }, NOW - time);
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

/** Tests that do not run: collected, and some of them ended */
function collect(state: LiveState, { done, total, failed = 0 }: { done: number; total: number; failed?: number }) {
	for (let index = 0; index < total; index++) state.testCollected(`other ${index}`);
	for (let index = 0; index < done; index++) state.testEnded(`other ${index}`, index < failed ? "failed" : "passed");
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
		state.fileQueued("file", { title: "tests/orders.test.ts" });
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
		state.fileQueued("one", { title: "tests/orders.test.ts" });
		state.fileQueued("two", { title: "tests/users.test.ts" });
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
		state.fileQueued("one", { title: "tests/orders.test.ts" });
		expect(render(state, { rows: 4 })).toEqual([" ⠋ 1 loading"]);
	});

	describe("T-127: progress", () => {
		const many = (count: number) => stateOf(...Array.from({ length: count }, () => ({ steps: passed(2) })));

		it("the last line, below `+n more` and inside of the window", () => {
			const state = collect(many(3), { done: 12, total: 40, failed: 1 });
			expect(render(state, { rows: 9 })).toEqual([
				" ⠋ Orders > Pay  3.1s",
				"     ✓ 1 Step 1  12ms",
				"     ✓ 2 Step 2  12ms",
				" +2 more",
				" 12 of 40 done, 1 failed",
			]);
			for (let rows = 5; rows < 20; rows++) {
				const lines = render(state, { rows });
				expect(lines.length, `${rows} rows`).toBeLessThanOrEqual(rows - 2);
				expect(lines[0], `${rows} rows`).toBe(" ⠋ Orders > Pay  3.1s");
				expect(lines.at(-1)).toBe(" 12 of 40 done, 1 failed");
			}
			expect(render(state, { rows: 5 })).toEqual([" ⠋ Orders > Pay  3.1s", " +2 more", " 12 of 40 done, 1 failed"]);
		});

		it("also between two files and while files load, not before the first test is known", () => {
			const state = new LiveState();
			state.fileQueued("one", { title: "tests/orders.test.ts" });
			expect(render(state)).toEqual([" ⠋ tests/orders.test.ts"]);
			collect(state, { done: 2, total: 2 });
			expect(render(state)).toEqual([" ⠋ tests/orders.test.ts", " 2 of 2 done"]);
			state.fileLoaded("one");
			expect(render(state)).toEqual([" 2 of 2 done"]);
			expect(render(state, { rows: 4 })).toEqual([" 2 of 2 done"]);
		});

		it("dimmed, only the failed part is red", () => {
			const state = collect(new LiveState(), { done: 1, total: 2 });
			expect(render(state, { color: true })).toEqual(["\u001b[2m 1 of 2 done\u001b[22m"]);
			state.testEnded("other 1", "failed");
			expect(render(state, { color: true })).toEqual(["\u001b[2m 2 of 2 done, \u001b[22m\u001b[31m1 failed\u001b[39m"]);
		});

		it.each([
			[4, 80, " ⠋ 4 running, 12 of 40 done  3.1s"],
			[4, 34, " ⠋ 4 running, 12 of 40 done  3.1s"],
			[4, 33, " ⠋ 4 running  3.1s"],
			[24, 20, " ⠋ 4 running  3.1s"],
		])("%i rows and %i columns: beside the number of those that run", (rows, columns, line) => {
			expect(render(collect(many(4), { done: 12, total: 40, failed: 1 }), { rows, columns })).toEqual([line]);
		});
	});

	describe("T-128: equal names", () => {
		const [A, B] = ["tests/a.test.ts", "tests/b.test.ts"];

		it("have their file before them, but not in different projects", () => {
			const get = { title: "Users > Get user" };
			const state = stateOf({ ...get, file: A }, { ...get, file: B }, { title: "Users > Log in", file: A });
			expect(render(state)).toEqual([
				` ⠋ ${A} > Users > Get user  3.1s`,
				` ⠋ ${B} > Users > Get user  3.1s`,
				" ⠋ Users > Log in  3.1s",
			]);
			add(state, { ...get, file: B, project: "node" });
			expect(render(state)).toEqual([
				` ⠋ ${A} > Users > Get user  3.1s`,
				` ⠋ ${B} > Users > Get user  3.1s`,
				" ⠋ Users > Log in  3.1s",
				" ⠋ |node| Users > Get user  3.1s",
			]);
			state.testEnded("test 1");
			expect(render(state)[0]).toBe(" ⠋ Users > Get user  3.1s");
		});

		it("also names that are equal without their secrets", () => {
			const state = stateOf({ title: "password=one", file: A }, { title: "password=two", file: B });
			expect(render(state)).toEqual([` ⠋ ${A} > password=***  3.1s`, ` ⠋ ${B} > password=***  3.1s`]);
		});

		it.each([
			["the file", ["tests/users/a.test.ts", "tests/users/b.test.ts"]],
			["a folder", ["packages/one/tests/users.test.ts", "packages/two/tests/users.test.ts"]],
			["the end of a word", ["tests/a-long-name-of-a-file-1.test.ts", "tests/a-long-name-of-a-file-2.test.ts"]],
			[
				"two of three have more in common",
				["tests/shop-of-books/a.test.ts", "tests/shop-of-books/b.test.ts", "c.test.ts"],
			],
			["wide characters", ["tests/注文の支払いとキャンセル一.test.ts", "tests/注文の支払いとキャンセル二.test.ts"]],
			["emoji of two parts", ["tests/👩.test.ts", "tests/👨.test.ts"]],
			["the start", ["a/tests/users.test.ts", "b/tests/users.test.ts"]],
		])("differ also when they are cut: %s", (_, files) => {
			const title = "Users of the shop > Get a user by the number of the last order";
			const state = stateOf(...files.map((file) => ({ title, file })), { title, file: `${files[0]}x`, attempt: 2 });
			for (let columns = 30; columns < 130; columns++) {
				const lines = render(state, { columns });
				expect(new Set(lines.map((line) => line.replace(" (retry x1)", ""))).size, lines.join("\n")).toBe(
					files.length + 1
				);
				for (const line of lines) expect(stringWidth(line)).toBeLessThanOrEqual(columns - 1);
				for (const line of lines) expect(line).toMatch(/r {2}3\.1s$|\(retry x1\) {2}3\.1s$/);
			}
		});

		it("start at the word that differs", () => {
			const title = "Users > Get a user by the number of the last order";
			const state = stateOf(...["a", "b"].map((name) => ({ title, file: `tests/orders/${name}.test.ts` })));
			expect(render(state, { columns: 50 })).toEqual([
				" ⠋ …a.test.ts > Users >…r of the last order  3.1s",
				" ⠋ …b.test.ts > Users >…r of the last order  3.1s",
			]);
		});

		it("different long names with the same end", () => {
			const end = "of the shop with a voucher and two addresses of the family";
			const state = stateOf({ title: `Orders > Pay an order ${end}` }, { title: `Orders > Cancel an order ${end}` });
			const lines = render(state, { columns: 45 });
			expect(lines[0]).toContain("…Pay an order");
			expect(lines[1]).toContain("…Cancel an order");
		});
	});

	describe("T-134: the project", () => {
		it("before all that runs and loads", () => {
			const state = stateOf({ project: "api", attempt: 2 }, { project: "ui\nkit" });
			state.hookStarted("one", { title: "Users", action: "starting components", project: "api" }, NOW);
			expect(render(state)).toEqual([
				" ⠋ |api| Orders > Pay (retry x1)  3.1s",
				" ⠋ |ui kit| Orders > Pay  3.1s",
				" ⠋ |api| Users  starting components  0.0s",
			]);
			const loading = new LiveState();
			loading.fileQueued("one", { title: "tests/a.test.ts", project: "api" });
			expect(render(loading)).toEqual([" ⠋ |api| tests/a.test.ts"]);
		});

		it("stays when the name is cut, and leaves room for the name", () => {
			const title = "Users of the shop > Get a user by the number of the last order";
			const state = stateOf({ title, project: "api" }, { title, project: "a project with a long name" });
			expect(render(state, { columns: 45 })).toEqual([
				" ⠋ |api| …the number of the last order  3.1s",
				" ⠋ |a project… …mber of the last order  3.1s",
			]);
			for (let columns = 30; columns < 130; columns++) {
				for (const line of render(state, { columns })) {
					expect(stringWidth(line)).toBeLessThanOrEqual(columns - 1);
					expect(line).toMatch(/^ ⠋ \|a.* .*order {2}3\.1s$/);
				}
			}
		});
	});

	it("T-135: characters that turn the direction of the text", () => {
		const turned = "\u202Egnp\u202C.\u2066a\u2069\u200F\u200E\u061C";
		const state = stateOf({ title: `Get ${turned}`, project: `${turned}`, steps: [[turned, "running", 100]] });
		add(state, { title: `Get ${turned}`, project: `${turned}`, file: `${turned}.ts` });
		expect(render(state)).toEqual([
			" ⠋ |gnp.a| Get gnp.a  3.1s",
			"     → 1 gnp.a  0.1s",
			" ⠋ |gnp.a| gnp.a.ts > Get gnp.a  3.1s",
		]);
		// Letters that are written from right to left, and signs that join, stay
		expect(render(stateOf({ title: "שלום 👨‍👩‍👧" }))).toEqual([" ⠋ שלום 👨‍👩‍👧  3.1s"]);
	});

	it("T-128: a name that is the start and the end of another one", () => {
		const title = "Orders of the shop > Pay an order with a voucher";
		const lines = render(stateOf({ title }, { title: `${title} > ${title}` }), { columns: 45 });
		expect(lines).toEqual([
			" ⠋ Orders of the sho…er with a voucher  3.1s",
			" ⠋ …voucher > Orders…er with a voucher  3.1s",
		]);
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
