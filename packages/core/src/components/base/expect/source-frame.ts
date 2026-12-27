import { existsSync } from "node:fs";
import path, { win32 } from "node:path";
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
const PACKAGE_RX = /[\\/]node_modules[\\/]/;
/** The functions of testurio in user-function.ts that call one of the user, or wait for it */
const USER_CALL_RX = /(?:^|[ .])(?:callUser|callHandler|awaitHandler)$/;
const NODE_INTERNAL_RX = /^(?:node:|internal[\\/])/;
/** Without a drive, and without the name of a computer */
const POSIX_URL_RX = /^file:\/\/\/(?![a-z]:)/i;
const DRIVE_RX = /^[a-z]:[\\/]/i;

/** Folders with the code of this package, as a stack names them: the real ones, also through a link */
const OWN_FOLDERS = findOwnFolders();

function findOwnFolders(): string[] {
	// The first frame is this function. That holds for CommonJS, ES modules and code run from its source.
	const [, own = ""] = new Error().stack?.split("\n") ?? [];
	const file = parseFrameLine(own)?.file;
	if (!file) return [];
	const { dirname, join } = rulesFor(file);
	let folder = dirname(file);
	while (!existsSync(join(folder, "package.json"))) {
		const parent = dirname(folder);
		if (parent === folder) return [];
		folder = parent;
	}
	return ["src", "dist"].map((name) => join(folder, name));
}

/** A path with a drive follows the rules of Windows on every system */
function rulesFor(file: string): path.PlatformPath {
	return DRIVE_RX.test(file) ? win32 : path;
}

/**
 * The path from a folder to a file in it, "" when both are the same, undefined for a file elsewhere.
 * Both separators, and names in another case, are the same on Windows.
 */
export function pathBelow(folder: string, file: string): string | undefined {
	const { isAbsolute, relative, sep } = rulesFor(file);
	if (!isAbsolute(file)) return undefined;
	const below = relative(folder, file);
	return below === ".." || below.startsWith(`..${sep}`) || isAbsolute(below) ? undefined : below;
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

/**
 * The first line of the user in the stack of an error that was made while testurio called a function of the user.
 * undefined for an error that was made elsewhere, for example at the level of a module: its line is not in the test.
 */
export function captureThrowFrame(stack: string): SourceFrame | undefined {
	let first: SourceFrame | undefined;
	for (const line of stack.split("\n")) {
		const frame = parseFrameLine(line);
		if (!frame) continue;
		if (!isInternalFrame(frame.file)) first ??= PACKAGE_RX.test(frame.file) ? undefined : frame;
		else if (USER_CALL_RX.test(frame.function ?? "") && isOwnFrame(frame.file)) return first;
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

/** One form for each file: on Windows, Vitest names a file as D:/a/b.ts, and Node as D:\a\b.ts or by its URL */
function toPath(file: string): string {
	if (DRIVE_RX.test(file)) return win32.normalize(file).replace(/^./, (drive) => drive.toUpperCase());
	if (!file.startsWith("file://")) return file;
	try {
		return toPath(fileURLToPath(file, { windows: !POSIX_URL_RX.test(file) }));
	} catch {
		return file;
	}
}

function isInternalFrame(file: string): boolean {
	return isOwnFrame(file) || NODE_INTERNAL_RX.test(file) || file === "<anonymous>";
}

function isOwnFrame(file: string): boolean {
	return OWN_FOLDERS.some((folder) => pathBelow(folder, file) !== undefined) || INSTALLED_RX.test(file);
}

export function formatSourceFrame(f: SourceFrame): string {
	return `${relativizePath(f.file)}:${f.line}:${f.column}`;
}

function relativizePath(file: string): string {
	try {
		return pathBelow(process.cwd(), file) || file;
	} catch {
		// The folder of the process was deleted
		return file;
	}
}
