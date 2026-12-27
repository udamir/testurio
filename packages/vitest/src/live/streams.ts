/**
 * What the main process writes to the terminal while the live part is there. As the window of Vitest does it, `write`
 * of the streams is replaced: the texts wait for the next drawing, which writes them all above the live part.
 */

import { nextTick } from "node:process";
import { Writable } from "node:stream";
import { sizeOf, type TerminalSize } from "./view";

/** `process.stdout` or `process.stderr` */
export interface Terminal extends NodeJS.WritableStream, TerminalSize {}

type Write = (text: Uint8Array | string) => void;

interface Part {
	/** Of the stream that the text belongs to */
	write: Write;
	bytes: Buffer;
}

/** Bytes of a text that waits for its line end */
const MAX_OPEN = 10_000;

export class Output {
	/** For the live part: what is written to it does not wait */
	readonly canvas: Canvas;
	private readonly write: Write;
	private readonly restores: Array<() => void> = [];
	private isCollecting = false;
	/** Lines that wait */
	private lines: Part[] = [];
	/** The text behind them, without a line end */
	private open: Part[] = [];
	private openSize = 0;
	/** The last text in the terminal has no line end */
	private isOpen = false;

	/** @param errors - Stays as it is when it is no terminal, or the same one */
	constructor(
		readonly terminal: Terminal,
		errors: Terminal
	) {
		this.write = this.lead(terminal);
		if (errors.isTTY && errors !== terminal) this.lead(errors);
		this.canvas = new Canvas(terminal, this.write);
	}

	/** From now on texts wait for `flush()` */
	collect(): void {
		this.isCollecting = true;
	}

	/** Writes all that waits. Later texts do not wait */
	end(): void {
		this.isCollecting = false;
		this.endOpen();
		this.flush();
	}

	/** Gives the streams back. Another tool may have replaced `write` once more: then it stays, and does nothing */
	close(): void {
		this.end();
		for (const restore of this.restores.splice(0)) restore();
	}

	get hasLines(): boolean {
		return this.lines.length > 0;
	}

	/** The text that waits for its line end */
	get openText(): string {
		return Buffer.concat(this.open.map(({ bytes }) => bytes)).toString();
	}

	/** Writes the lines that wait */
	flush(): void {
		const texts: Array<{ write: Write; bytes: Buffer[] }> = [];
		for (const { write, bytes } of this.lines.splice(0)) {
			const last = texts.at(-1);
			if (last?.write === write) last.bytes.push(bytes);
			else texts.push({ write, bytes: [bytes] });
		}
		for (const { write, bytes } of texts) {
			const text = Buffer.concat(bytes);
			write(text);
			this.written(text);
		}
	}

	/** The live part starts on a line of its own, because the whole line is erased with it */
	endLine(): void {
		if (this.isOpen) this.write("\n");
		this.isOpen = false;
	}

	private lead(stream: Terminal): Write {
		const original = stream.write;
		const write: Write = (text) => Reflect.apply(original, stream, [text]);
		const own = (chunk: Uint8Array | string, ...rest: unknown[]): boolean => {
			if (!this.isCollecting) {
				const isReady = Reflect.apply(original, stream, [chunk, ...rest]);
				this.written(chunk);
				return isReady;
			}
			const encoding = rest.find((one) => typeof one === "string" && Buffer.isEncoding(one));
			this.add(write, typeof chunk === "string" ? Buffer.from(chunk, encoding) : Buffer.from(chunk));
			const done = rest.find((one) => typeof one === "function");
			if (done) nextTick(done);
			return true;
		};
		stream.write = own;
		this.restores.push(() => {
			if (stream.write === own) stream.write = original;
		});
		return write;
	}

	private add(write: Write, bytes: Buffer): void {
		const end = bytes.lastIndexOf("\n") + 1;
		if (end > 0) {
			this.endOpen();
			this.lines.push({ write, bytes: bytes.subarray(0, end) });
		}
		if (end < bytes.length) this.open.push({ write, bytes: bytes.subarray(end) });
		this.openSize += bytes.length - end;
		if (this.openSize > MAX_OPEN) this.endOpen();
	}

	private endOpen(): void {
		this.lines.push(...this.open.splice(0));
		this.openSize = 0;
	}

	private written(text: Uint8Array | string): void {
		if (text.length > 0) this.isOpen = text.at(-1) !== (typeof text === "string" ? "\n" : 10);
	}
}

/**
 * No line wraps meanwhile. A terminal may show joined characters wider than they are counted, and the part of a line
 * that has wrapped would stay when the live part is erased.
 */
const [NO_WRAP, WRAP] = ["\u001b[?7l", "\u001b[?7h"];

/** The terminal as `log-update` needs it: with a size that is never 0 */
class Canvas extends Writable {
	readonly isTTY = true;

	constructor(
		private readonly terminal: Terminal,
		write: Write
	) {
		super({
			decodeStrings: false,
			write(text, _encoding, done) {
				write(`${NO_WRAP}${text}${WRAP}`);
				done();
			},
		});
	}

	get rows(): number {
		return sizeOf(this.terminal).rows;
	}

	get columns(): number {
		return sizeOf(this.terminal).columns;
	}
}
