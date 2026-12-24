import { existsSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface SourceFrame {
	file: string;
	line: number;
	column: number;
	function?: string;
}

const FRAME_PAREN = /^\s*at\s+(.+?)\s+\((.+):(\d+):(\d+)\)\s*$/;
const FRAME_PLAIN = /^\s*at\s+(?:async\s+)?(.+):(\d+):(\d+)\s*$/;
const INSTALLED_RX = /[\\/]node_modules[\\/]@?testurio[\\/]/;
const NODE_INTERNAL_RX = /^(?:node:|internal[\\/])/;
const DRIVE_RX = /^file:\/\/\/[a-z]:/i;

/** Folders with the code of this package, as a stack names them: the real ones, also through a link */
const OWN_FOLDERS = findOwnFolders();

function findOwnFolders(): string[] {
	// The first frame is this function. That holds for CommonJS, ES modules and code run from its source.
	const [, own = ""] = new Error().stack?.split("\n") ?? [];
	const file = parseFrameLine(own)?.file;
	if (!file) return [];
	let folder = dirname(file);
	while (!existsSync(join(folder, "package.json"))) {
		const parent = dirname(folder);
		if (parent === folder) return [];
		folder = parent;
	}
	return ["src", "dist"].map((name) => join(folder, name) + sep);
}

export function captureSourceFrame(skipFn?: (...args: never) => unknown, errStack?: string): SourceFrame | undefined {
	let stack = errStack;
	if (!stack) {
		const stub: { stack?: string } = {};
		Error.captureStackTrace(stub, skipFn ?? captureSourceFrame);
		stack = stub.stack;
	}
	if (!stack) return undefined;

	for (const rawLine of stack.split("\n")) {
		const parsed = parseFrameLine(rawLine);
		if (!parsed) continue;
		if (isInternalFrame(parsed.file)) continue;
		return parsed;
	}
	return undefined;
}

function parseFrameLine(line: string): SourceFrame | undefined {
	const m1 = FRAME_PAREN.exec(line);
	if (m1) return { function: m1[1], file: toPath(m1[2]), line: Number(m1[3]), column: Number(m1[4]) };
	const m2 = FRAME_PLAIN.exec(line);
	if (m2) return { file: toPath(m2[1]), line: Number(m2[2]), column: Number(m2[3]) };
	return undefined;
}

function toPath(file: string): string {
	if (!file.startsWith("file://")) return file;
	try {
		return fileURLToPath(file, { windows: DRIVE_RX.test(file) });
	} catch {
		return file;
	}
}

function isInternalFrame(file: string): boolean {
	return (
		OWN_FOLDERS.some((folder) => file.startsWith(folder)) ||
		INSTALLED_RX.test(file) ||
		NODE_INTERNAL_RX.test(file) ||
		file === "<anonymous>"
	);
}

export function formatSourceFrame(f: SourceFrame): string {
	const rel = relativizePath(f.file);
	return `${rel}:${f.line}:${f.column}`;
}

function relativizePath(file: string): string {
	try {
		const root = process.cwd() + sep;
		if (file.startsWith(root)) return file.slice(root.length);
	} catch {
		/* fall through */
	}
	return file;
}
