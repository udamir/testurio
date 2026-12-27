/**
 * When the live view is used, and what stands between it and the terminal.
 */

import { WriteStream } from "node:tty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultReporter, DotReporter, JUnitReporter, TapFlatReporter, VerboseReporter } from "vitest/node";
import { secondReporter } from "../../packages/vitest/src/live/second-reporter";
import { StepSender } from "../../packages/vitest/src/live/step-sender";
import { hasColor, isLive, type ReporterView, type TerminalSize } from "../../packages/vitest/src/live/view";
import type { StepMessage } from "../../packages/vitest/src/messages";

const TERMINAL = { isTTY: true, rows: 24, columns: 80 };
const PIPE = { isTTY: undefined, rows: undefined, columns: undefined };

describe("choice of the view", () => {
	it.each<[string, ReporterView, TerminalSize, NodeJS.ProcessEnv, boolean]>([
		["a terminal", "auto", TERMINAL, { TERM: "xterm-256color" }, true],
		["a terminal without a known size", "auto", { isTTY: true }, {}, true],
		["a pipe", "auto", PIPE, {}, false],
		["CI", "auto", TERMINAL, { CI: "1" }, false],
		["CI=true", "auto", TERMINAL, { CI: "true" }, false],
		["CI=false", "auto", TERMINAL, { CI: "false" }, true],
		["CI=0", "auto", TERMINAL, { CI: "0" }, true],
		["an empty CI", "auto", TERMINAL, { CI: "" }, true],
		["a terminal that moves no cursor", "auto", TERMINAL, { TERM: "dumb" }, false],
		["the smallest window", "auto", { isTTY: true, rows: 5, columns: 30 }, {}, true],
		["4 rows", "auto", { isTTY: true, rows: 4, columns: 30 }, {}, false],
		["29 columns", "auto", { isTTY: true, rows: 5, columns: 29 }, {}, false],
		["live in CI", "live", TERMINAL, { CI: "1", TERM: "dumb" }, true],
		["a window of 0 columns", "auto", { isTTY: true, rows: 24, columns: 0 }, {}, false],
		["a window of 0 rows", "auto", { isTTY: true, rows: 0, columns: 80 }, {}, false],
		["no number as size", "auto", { isTTY: true, rows: Number.NaN, columns: Number.NaN }, {}, false],
		["live without a size", "live", { isTTY: true, rows: 0, columns: 0 }, {}, true],
		["live in a small window", "live", { isTTY: true, rows: 4, columns: 20 }, {}, true],
		["live in a pipe", "live", PIPE, {}, false],
		["plain in a terminal", "plain", TERMINAL, {}, false],
		["plain in a pipe", "plain", PIPE, {}, false],
	])("T-108: %s", (_, view, terminal, env, expected) => {
		expect(isLive(view, terminal, env)).toBe(expected);
	});

	it.each<[NodeJS.ProcessEnv, boolean]>([
		[{}, true],
		[{ CI: "false" }, true],
		[{ CI: "0" }, true],
		[{ CI: "" }, true],
		[{ CI: "true" }, false],
		[{ CI: "1" }, false],
		[{ CI: "true", FORCE_COLOR: "1" }, true],
		[{ CI: "false", NO_COLOR: "1" }, false],
		[{ CI: "false", TERM: "dumb" }, false],
	])("T-119: colours in a terminal with %j", (env, expected) => {
		const { getColorDepth } = WriteStream.prototype;
		expect(hasColor({ ...TERMINAL, getColorDepth }, { TERM: "xterm-256color", ...env })).toBe(expected);
	});

	it.each<[string | undefined, Array<string | object>]>([
		["default", ["./testurio.ts", "default"]],
		["verbose", [["junit", {}], ["verbose", {}], {}]],
		["tap-flat", ["tap-flat"]],
		[undefined, ["junit", ["json", {}], "html", "blob", "github-actions", "./default.ts", {}]],
		[undefined, []],
	])("finds the reporter that writes to the terminal too: %s", (name, reporters) => {
		expect(secondReporter(reporters)).toBe(name);
	});

	it("T-132: finds an object whose class extends a reporter that writes to the terminal", () => {
		class Own extends VerboseReporter {}
		class Company extends DotReporter {}
		const nameless = new (class extends class extends DefaultReporter {} {})();
		const own = new Own();
		// As `export default class extends DefaultReporter {}`
		const { default: Exported } = { default: class extends DefaultReporter {} };
		const others = [new Company(), new DefaultReporter(), new TapFlatReporter(), nameless, new Exported(), new Own()];
		const names = others.map((other) => {
			return secondReporter(["junit", own, {}, other], own);
		});
		expect(names).toEqual([
			"Company",
			"DefaultReporter",
			"TapFlatReporter",
			"DefaultReporter",
			"DefaultReporter",
			"Own",
		]);
		expect(secondReporter([own, new JUnitReporter({}), {}, "./own.ts"], own)).toBeUndefined();
		// Of another copy of Vitest
		const copy = { TapReporter: class {} };
		expect(secondReporter([own, new copy.TapReporter()], own)).toBe("TapReporter");
		expect(secondReporter([Object.create(null), new (class {})()], own)).toBeUndefined();
		// The name that stands in the config is found first
		expect(secondReporter([new Company(), ["dot", {}]], own)).toBe("dot");
	});
});

describe("StepSender", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	const step = (stepNumber: number, status?: StepMessage["status"]): StepMessage => ({
		stepNumber,
		type: "waitEvent",
		description: "Wait",
		startTime: 1,
		status,
	});

	it("uses the clock that a test cannot change", async () => {
		const send = vi.fn();
		const sender = new StepSender(send);
		sender.add(step(1));
		vi.advanceTimersByTime(1000);
		expect(send).not.toHaveBeenCalled();
		vi.useRealTimers();
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	});

	it("sends the last state of each step that has changed, together", async () => {
		vi.useRealTimers();
		const sent: string[][] = [];
		const sender = new StepSender((steps) => {
			sent.push(steps.map(({ stepNumber, status = "runs" }) => `${stepNumber} ${status}`));
		});
		sender.add(step(1));
		sender.add(step(1, "passed"));
		sender.add(step(2));
		await vi.waitFor(() => expect(sent).toEqual([["1 passed", "2 runs"]]));
		sender.add(step(2, "failed"));
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		expect(sent[1]).toEqual(["2 failed"]);
	});

	it("sends nothing after the end of the try", async () => {
		vi.useRealTimers();
		const send = vi.fn();
		const sender = new StepSender(send);
		sender.add(step(1));
		sender.stop();
		sender.add(step(2));
		const unused = new StepSender(send);
		unused.stop();
		unused.add(step(1));
		await new Promise((resolve) => setTimeout(resolve, 120));
		expect(send).not.toHaveBeenCalled();
	});
});
