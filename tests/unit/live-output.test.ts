/**
 * What the main process writes while the live part is there: the order, the streams and the lines of it.
 */

import { Writable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { Output } from "../../packages/vitest/src/live/streams";

/** Streams that write into one list */
function streams({ errorsAreTTY = true } = {}) {
	const written: string[] = [];
	const create = (name: string, isTTY: boolean) => {
		const write = (chunk: Buffer, _: unknown, done: () => void) => {
			written.push(`${name}:${chunk}`);
			done();
		};
		return Object.assign(new Writable({ write }), { isTTY, rows: 24, columns: 80 });
	};
	const terminal = create("out", true);
	const errors = create("err", errorsAreTTY);
	return { terminal, errors, written, output: new Output(terminal, errors) };
}

describe("Output", () => {
	it("T-131: keeps the order of all lines and the stream of each", () => {
		const { terminal, errors, written, output } = streams();
		terminal.write("before\n");
		output.collect();
		terminal.write("1\n");
		terminal.write("2\n3\n");
		errors.write("4\n");
		terminal.write("5\n");
		expect([written, output.hasLines]).toEqual([["out:before\n"], true]);
		output.flush();
		expect(written.splice(0)).toEqual(["out:before\n", "out:1\n2\n3\n", "err:4\n", "out:5\n"]);
		expect(output.hasLines).toBe(false);
		output.flush();
		output.end();
		terminal.write("after\n");
		errors.write("late");
		expect(written).toEqual(["out:after\n", "err:late"]);
	});

	it("T-131: one stream for both", () => {
		const { terminal, written } = streams();
		const output = new Output(terminal, terminal);
		output.collect();
		terminal.write("1\n");
		output.flush();
		expect([written, output.hasLines]).toEqual([["out:1\n"], false]);
	});

	it("T-131: a text waits for its line end, also when the other stream has the rest of the line", () => {
		const { terminal, errors, written, output } = streams();
		output.collect();
		terminal.write("a\nb");
		terminal.write(".");
		errors.write(".c");
		output.flush();
		expect([written.splice(0), output.openText]).toEqual([["out:a\n"], "b..c"]);
		terminal.write("d\ne");
		output.flush();
		expect([written.splice(0), output.openText]).toEqual([["out:b.", "err:.c", "out:d\n"], "e"]);
		output.end();
		expect([written, output.openText]).toEqual([["out:e"], ""]);
	});

	it("T-131: a long text without a line end does not wait for ever", () => {
		const { terminal, written, output } = streams();
		output.collect();
		terminal.write("x".repeat(10_000));
		output.flush();
		expect([written.length, output.openText.length]).toEqual([0, 10_000]);
		terminal.write("y");
		output.flush();
		expect([written[0].length, output.openText]).toEqual([10_005, ""]);
		// The live part starts below it, and the size counts from 0
		output.endLine();
		output.endLine();
		terminal.write("z");
		output.flush();
		expect([written.slice(1), output.openText]).toEqual([["out:\n"], "z"]);
	});

	it.each([
		["a line", "a\n", []],
		["a text", "a", ["out:\n"]],
		["no text", "", []],
		["bytes of a line", Buffer.from("a\n"), []],
		["bytes of a text", Buffer.from("a"), ["out:\n"]],
	])("the live part starts on its own line after %s", (_, text, added) => {
		const { terminal, errors, written, output } = streams();
		terminal.write("first\n");
		errors.write(text);
		written.length = 0;
		output.collect();
		output.endLine();
		expect(written).toEqual(added);
	});

	it("T-131: takes all that `write` of a stream takes", async () => {
		const { terminal, written, output } = streams();
		output.collect();
		const bytes = Buffer.from("€");
		terminal.write(bytes.subarray(0, 1));
		terminal.write(new Uint8Array(bytes.subarray(1)));
		terminal.write("0a", "hex");
		const reused = Buffer.from("one\n");
		terminal.write(reused);
		reused.write("two\n");
		const done = vi.fn();
		expect(terminal.write("a\n", done)).toBe(true);
		terminal.write("YQo=", "base64", done);
		expect(done).not.toHaveBeenCalled();
		await pause(1);
		expect(done).toHaveBeenCalledTimes(2);
		output.end();
		expect(written).toEqual(["out:€\none\na\na\n"]);
		// Then the stream does it
		terminal.write("Yg==", "base64", done);
		await pause(1);
		expect([written.at(-1), done.mock.calls.length]).toEqual(["out:b", 3]);
	});

	it("T-131: many writes one after another in the callback of the one before", async () => {
		const { terminal, written, output } = streams();
		output.collect();
		await new Promise<void>((resolve) => {
			let left = 20_000;
			const next = () => (left-- > 0 ? terminal.write(".", next) : resolve());
			next();
		});
		output.end();
		expect(written.join("").replaceAll("out:", "")).toBe(".".repeat(20_000));
	});

	it("leaves a stream alone that is no terminal", () => {
		const { errors, written, output } = streams({ errorsAreTTY: false });
		output.collect();
		errors.write("a");
		expect(written).toEqual(["err:a"]);
		output.endLine();
		expect(written).toEqual(["err:a"]);
	});

	it("the same stream for both", () => {
		const { terminal, written } = streams();
		const output = new Output(terminal, terminal);
		output.collect();
		terminal.write("a\n");
		output.end();
		expect(written).toEqual(["out:a\n"]);
	});

	it("gives the streams back, but not over the head of another tool", () => {
		const { terminal, errors, written, output } = streams();
		output.collect();
		terminal.write("a");
		const { write } = errors;
		const foreign = (text: string) => Reflect.apply(write, errors, [text]);
		errors.write = foreign;
		output.close();
		expect(terminal.write).toBe(Writable.prototype.write);
		expect(errors.write).toBe(foreign);
		terminal.write("b");
		errors.write("c");
		expect(written).toEqual(["out:a", "out:b", "err:c"]);
	});

	it("T-132: a tool that has kept `write` and calls it later does no harm", () => {
		const { terminal, written, output } = streams();
		const { write } = terminal;
		const kept: string[] = [];
		// As the window of Vitest
		terminal.write = (text: string) => kept.push(text) > 0;
		output.collect();
		terminal.write("a\n");
		output.canvas.write("live part");
		for (const text of kept) Reflect.apply(write, terminal, [text]);
		output.end();
		// The live part does not wrap
		expect(written).toEqual(["out:\u001b[?7llive part\u001b[?7h", "out:a\n"]);
	});

	it("tells an error of the stream", () => {
		const { terminal, output } = streams();
		output.collect();
		expect(() => terminal.write(undefined)).toThrow(TypeError);
	});

	it.each([
		[0, 0],
		[Number.NaN, Number.NaN],
		[undefined, undefined],
	])("T-133: a terminal that tells the size %s x %s", (rows, columns) => {
		const { terminal, output } = streams();
		Object.assign(terminal, { rows, columns });
		expect([output.canvas.rows, output.canvas.columns]).toEqual([24, 80]);
		Object.assign(terminal, { rows: 3, columns: 1 });
		expect([output.canvas.rows, output.canvas.columns]).toEqual([3, 1]);
	});
});
