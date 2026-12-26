/**
 * When the live view is used, and what stands between it and the terminal.
 */

import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StepSender } from "../../packages/vitest/src/live/step-sender";
import { LastText } from "../../packages/vitest/src/live/streams";
import { isLive, type ReporterView, secondReporter, type TerminalSize } from "../../packages/vitest/src/live/view";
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
		["an empty CI", "auto", TERMINAL, { CI: "" }, true],
		["a terminal that moves no cursor", "auto", TERMINAL, { TERM: "dumb" }, false],
		["the smallest window", "auto", { isTTY: true, rows: 5, columns: 30 }, {}, true],
		["4 rows", "auto", { isTTY: true, rows: 4, columns: 30 }, {}, false],
		["29 columns", "auto", { isTTY: true, rows: 5, columns: 29 }, {}, false],
		["live in CI", "live", TERMINAL, { CI: "1", TERM: "dumb" }, true],
		["live in a small window", "live", { isTTY: true, rows: 4, columns: 20 }, {}, true],
		["live in a pipe", "live", PIPE, {}, false],
		["plain in a terminal", "plain", TERMINAL, {}, false],
		["plain in a pipe", "plain", PIPE, {}, false],
	])("T-108: %s", (_, view, terminal, env, expected) => {
		expect(isLive(view, terminal, env)).toBe(expected);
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

describe("LastText", () => {
	/** `written` is what `bytesWritten` of a terminal tells */
	const stream = (isTTY: boolean) => Object.assign(new PassThrough(), { isTTY, bytesWritten: 0 });

	it("knows whether the last text has a line end", () => {
		const terminal = stream(true);
		const text = new LastText({ terminal, errors: stream(false) });
		expect(text.isOpen).toBe(false);
		text.around(() => (terminal.bytesWritten += 3), false);
		expect([text.isOpen, text.checkOthers()]).toEqual([true, false]);
		text.around(() => (terminal.bytesWritten += 3), true);
		expect([text.isOpen, text.checkOthers()]).toEqual([false, false]);
		// The inner one knows it
		text.around(() => text.around(() => (terminal.bytesWritten += 3), false));
		expect(text.isOpen).toBe(true);
	});

	it("sees the text of others, on stderr only when it is a terminal", () => {
		const [terminal, errors, file] = [stream(true), stream(true), stream(false)];
		const [text, other] = [new LastText({ terminal, errors }), new LastText({ terminal, errors: file })];
		file.bytesWritten += 5;
		expect([other.checkOthers(), other.isOpen]).toEqual([false, false]);
		errors.bytesWritten += 5;
		expect([text.checkOthers(), text.isOpen, text.checkOthers()]).toEqual([true, true, false]);
		terminal.bytesWritten += 5;
		expect([other.checkOthers(), other.isOpen]).toEqual([true, true]);
	});

	it("keeps what a failed call has written", () => {
		const terminal = stream(true);
		const text = new LastText({ terminal, errors: stream(false) });
		const fail = () => {
			terminal.bytesWritten += 3;
			throw new Error("closed");
		};
		expect(() => text.around(fail, true)).toThrow("closed");
		expect(text.checkOthers()).toBe(false);
	});
});
