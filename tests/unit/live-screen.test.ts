/**
 * The live part in a window, one drawing after another.
 */

import { Writable } from "node:stream";
import xterm from "@xterm/headless";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveScreen, type ScreenOptions } from "../../packages/vitest/src/live/screen";
import { Output } from "../../packages/vitest/src/live/streams";

/** Between two drawings (ms) */
const INTERVAL = 100;

/** A process with a terminal, whose live part shows `lines` */
class Window extends Writable {
	readonly isTTY = true;
	lines: string[] = [];
	readonly output: Output;
	readonly onError = vi.fn();
	private readonly terminal;
	private screen?: LiveScreen;

	constructor(
		public columns = 40,
		public rows = 12
	) {
		super({
			write: (text, _, done) => {
				this.terminal.write(text);
				done();
			},
		});
		this.terminal = new xterm.Terminal({ cols: columns, rows, convertEol: true, allowProposedApi: true });
		this.output = new Output(this, new Writable());
	}

	start(render: ScreenOptions["render"] = () => this.lines): this {
		this.screen = new LiveScreen({ output: this.output, render, onError: this.onError });
		return this;
	}

	stop(): void {
		this.screen?.stop();
	}

	resize(columns: number, rows = this.rows): void {
		Object.assign(this, { columns, rows });
		this.terminal.resize(columns, rows);
	}

	/** All lines after the next drawing */
	async drawn(): Promise<string[]> {
		vi.advanceTimersByTime(INTERVAL);
		return this.shown();
	}

	/** All lines, without the empty ones at the end */
	async shown(): Promise<string[]> {
		await new Promise<void>((resolve) => this.terminal.write("", resolve));
		const { active } = this.terminal.buffer;
		const lines = Array.from({ length: active.length }, (_, index) => active.getLine(index)?.translateToString(true));
		return lines.join("\n").trimEnd().split("\n");
	}
}

describe("LiveScreen", () => {
	beforeEach(() => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
	afterEach(() => void vi.useRealTimers());

	it("T-131: lines stay above the live part, in one drawing", async () => {
		const window = new Window().start();
		window.lines = ["one", "two"];
		window.write("a\n");
		expect(await window.shown()).toEqual([""]);
		expect(await window.drawn()).toEqual(["a", "", "one", "two"]);
		window.write("b\n");
		window.write("c\n");
		window.lines = ["one"];
		expect(await window.drawn()).toEqual(["a", "b", "c", "", "one"]);
		window.lines = [];
		expect(await window.drawn()).toEqual(["a", "b", "c"]);
		window.lines = ["two"];
		window.write("d\n");
		await window.drawn();
		window.write("e\nf");
		window.stop();
		expect(await window.shown()).toEqual(["a", "b", "c", "d", "e", "f"]);
		expect(await window.drawn()).toEqual(["a", "b", "c", "d", "e", "f"]);
	});

	it("T-131: a text in pieces is one line", async () => {
		const window = new Window().start();
		window.lines = ["one"];
		for (let count = 1; count <= 3; count++) {
			window.write(".");
			expect(await window.drawn()).toEqual([".".repeat(count), "", "one"]);
		}
		window.lines = [];
		expect(await window.drawn()).toEqual(["..."]);
		window.lines = ["one"];
		window.write(" done\n");
		expect(await window.drawn()).toEqual(["... done", "", "one"]);
		window.stop();
		expect(await window.shown()).toEqual(["... done"]);
	});

	it("T-131: a progress that starts its line again and again, a long one, and one with codes", async () => {
		const window = new Window(20).start();
		window.lines = ["one"];
		window.write("progress 1\r");
		expect(await window.drawn()).toEqual(["progress 1", "", "one"]);
		window.write("progress 2\u001b[K\rpassword=s3cret");
		expect(await window.drawn()).toEqual(["password=***", "", "one"]);
		window.write("\r\u001b[Kready\n");
		expect(await window.drawn()).toEqual(["ready", "", "one"]);
		window.write("\r\u001b[K");
		expect(await window.drawn()).toEqual(["ready", "", "one"]);
		window.write("0123456789012345678901234");
		expect(await window.drawn()).toEqual(["ready", "012345678901234567…", "", "one"]);
	});

	it("T-131: a text that has been open before the live part stays", async () => {
		const window = new Window();
		window.write("open");
		window.start();
		window.lines = ["one"];
		expect(await window.drawn()).toEqual(["open", "", "one"]);
		window.stop();
		expect(await window.shown()).toEqual(["open"]);
	});

	it("tells the room that is left, and shows no open text in the smallest windows", async () => {
		const rows: number[] = [];
		const window = new Window(20, 6).start((options) => {
			rows.push(options.rows);
			return ["one"];
		});
		await window.drawn();
		window.write("open");
		expect(await window.drawn()).toEqual(["open", "", "one"]);
		window.resize(20, 5);
		expect((await window.drawn()).slice(-2)).toEqual(["", "one"]);
		expect(rows).toEqual([6, 5, 5]);
	});

	it.each([
		["shorter", ["one"]],
		["of the same length", ["-".repeat(39), "two"]],
	])("T-117: a window that gets narrower keeps no copy, then a live part that is %s", async (_, next) => {
		const window = new Window(40).start();
		window.write("a\nb\n");
		window.lines = ["-".repeat(39), "two"];
		await window.drawn();
		window.resize(15);
		window.lines = next.map((line) => line.slice(0, 14));
		expect(await window.drawn()).toEqual(["a", "b", "", ...window.lines]);
		window.resize(40);
		expect(await window.drawn()).toEqual(["a", "b", "", ...window.lines]);
	});

	it("T-117: the end in a window that got narrower since the last drawing", async () => {
		const window = new Window(40).start();
		window.write("a\n");
		window.lines = ["-".repeat(39), "two"];
		await window.drawn();
		window.resize(15);
		window.stop();
		expect(await window.shown()).toEqual(["a"]);
	});

	it("T-104: joined characters that the terminal shows wider than they are counted leave no copy", async () => {
		const window = new Window(40).start();
		const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}";
		window.write("a\n");
		for (const time of ["0.1s", "0.2s", "0.3s"]) {
			window.lines = [`${family.repeat(12)}  ${time}`, "two"];
			const shown = await window.drawn();
			expect(shown).toHaveLength(4);
			expect([shown[0], shown[1], shown[3]]).toEqual(["a", "", "two"]);
		}
		// Only while it is drawn
		const long = "-".repeat(50);
		window.write(`${long}\n`);
		expect((await window.drawn()).slice(0, 3)).toEqual(["a", "-".repeat(40), "-".repeat(10)]);
		window.stop();
		window.write(`${long}\n`);
		const line = ["-".repeat(40), "-".repeat(10)];
		expect(await window.shown()).toEqual(["a", ...line, ...line]);
	});

	it("keys of the user move the cursor", async () => {
		const window = new Window().start();
		window.lines = ["one"];
		window.write("a");
		await window.drawn();
		window.output.canvas.write("^C");
		window.write("b\n");
		expect(await window.drawn()).toEqual(["ab", "", "one"]);
	});

	it.each([0, Number.NaN, undefined])("T-133: a terminal that tells the size %s", async (size) => {
		const window = new Window().start(({ rows, columns }) => [`${rows} x ${columns}`]);
		window.write("a\n");
		await window.drawn();
		Object.assign(window, { columns: size, rows: size });
		window.write("b\n");
		expect(await window.drawn()).toEqual(["a", "b", "", "24 x 80"]);
		window.stop();
		expect(await window.shown()).toEqual(["a", "b"]);
		expect(window.onError).not.toHaveBeenCalled();
	});

	it("T-133: the smallest window", async () => {
		const window = new Window().start(({ columns }) => ["abc".slice(0, columns - 1)]);
		window.write("1\n");
		await window.drawn();
		window.resize(2, 1);
		window.write("2\n3");
		await window.drawn();
		window.stop();
		expect((await window.shown()).slice(-2)).toEqual(["2", "3"]);
		expect(window.onError).not.toHaveBeenCalled();
	});

	it("T-116: an error ends the drawings and is told once. What waits is written", async () => {
		const window = new Window();
		const error = new Error("no size");
		let isBroken = false;
		window.onError.mockImplementation(() => window.stop());
		window.start(() => {
			if (isBroken) throw error;
			return ["one"];
		});
		window.write("a\n");
		await window.drawn();
		isBroken = true;
		window.write("b\n");
		expect(await window.drawn()).toEqual(["a", "b"]);
		window.write("c\n");
		expect(await window.drawn()).toEqual(["a", "b", "c"]);
		expect(window.onError.mock.calls).toEqual([[error]]);
	});

	it("T-116: an error at the end loses no text", async () => {
		const window = new Window().start(() => ["one"]);
		window.write("a\n");
		await window.drawn();
		window.write("b\nc");
		let hasFailed = false;
		Object.defineProperty(window, "columns", {
			get() {
				hasFailed = true;
				throw new Error("no size");
			},
		});
		expect(() => window.stop()).toThrow("no size");
		expect(hasFailed).toBe(true);
		expect((await window.shown()).slice(-2)).toEqual(["b", "c"]);
		window.write("d\n");
		expect((await window.shown()).at(-1)).toBe("cd");
	});
});
