/**
 * Leads what Vitest writes to the terminal around the live part: its own lines, and what a test writes to `stdout`
 * without `console`. `process.stdout` itself stays as it is, because other tools use it too.
 */

import { Console } from "node:console";
import type { Vitest } from "vitest/node";
import type { TerminalSize } from "./view";

/** `process.stdout` */
export interface Terminal extends NodeJS.WritableStream, TerminalSize {
	/** Of everybody who writes to it */
	bytesWritten?: number;
}

export interface TerminalStreams {
	terminal: Terminal;
	/** `process.stderr`, which is the same terminal most of the time */
	errors: Terminal;
}

/** Knows whether the last text in the terminal has a line end, and whether somebody else has written to it */
export class LastText {
	/** The cursor stands behind a text without a line end */
	isOpen = false;
	private written: number;

	constructor(private readonly streams: TerminalStreams) {
		this.written = this.countWritten();
	}

	/** @param endsLine - Whether the text ends its line. Not needed when calls inside of `print` have told it */
	around<T>(print: () => T, endsLine?: boolean): T {
		this.checkOthers();
		try {
			return print();
		} finally {
			if (endsLine !== undefined) this.isOpen = !endsLine;
			this.written = this.countWritten();
		}
	}

	/** Whether code that writes to `process.stdout` itself has written since the last call. Its text may be open */
	checkOthers(): boolean {
		const written = this.countWritten();
		if (written === this.written) return false;
		this.written = written;
		this.isOpen = true;
		return true;
	}

	private countWritten(): number {
		const { terminal, errors } = this.streams;
		return (terminal.bytesWritten ?? 0) + (errors.isTTY ? (errors.bytesWritten ?? 0) : 0);
	}
}

/** @param endsLine - The next text starts on a new line */
export type Print = <T>(write: () => T, endsLine: boolean) => T;

export function leadStreams(logger: Vitest["logger"], print: Print): void {
	logger.outputStream = led(logger.outputStream, print);
	logger.errorStream = led(logger.errorStream, print);
	logger.console = new Console({ stdout: logger.outputStream, stderr: logger.errorStream });
}

/** The same stream but for `write` */
function led<T extends Terminal>(stream: T, print: Print): T {
	const write = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
		const endsLine = chunk.at(-1) === (typeof chunk === "string" ? "\n" : 10);
		return print(() => Reflect.apply(stream.write, stream, [chunk, ...rest]), endsLine);
	};
	return new Proxy(stream, {
		get(target, name) {
			if (name === "write") return write;
			const value: unknown = Reflect.get(target, name);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
