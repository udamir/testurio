/**
 * source-frame unit tests
 *
 * Tests for the zero-dep V8 stack frame parser used by the expect API.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	captureSourceFrame,
	captureThrowFrame,
	formatSourceFrame,
	pathBelow,
	type SourceFrame,
} from "../../packages/core/src/components/base/expect/source-frame";

describe("captureSourceFrame", () => {
	it("parses paren-form frames", () => {
		const stack = [
			"Error",
			"    at Object.foo (/home/user/proj/tests/x.test.ts:42:21)",
			"    at /home/user/proj/packages/core/src/components/base/expect/expect.ts:10:5",
		].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame).toEqual({
			function: "Object.foo",
			file: "/home/user/proj/tests/x.test.ts",
			line: 42,
			column: 21,
		});
	});

	it("parses plain-form frames", () => {
		const stack = ["Error", "    at /home/user/proj/tests/x.test.ts:42:21"].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame).toEqual({
			file: "/home/user/proj/tests/x.test.ts",
			line: 42,
			column: 21,
		});
	});

	it("skips testurio internal frames (packages/core/src)", () => {
		const own = join(process.cwd(), "packages/core/src/components/base/expect/matchers/equality.ts");
		const stack = [
			"Error",
			`    at toBe (${own}:10:5)`,
			"    at predicate (/home/user/proj/tests/foo.test.ts:55:10)",
		].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame?.file).toBe("/home/user/proj/tests/foo.test.ts");
		expect(frame?.line).toBe(55);
	});

	it("skips node:internal frames", () => {
		const stack = [
			"Error",
			"    at processTicksAndRejections (node:internal/process/task_queues:96:5)",
			"    at /home/user/proj/tests/foo.test.ts:55:10",
		].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame?.file).toBe("/home/user/proj/tests/foo.test.ts");
	});

	it("skips <anonymous> frames", () => {
		const stack = ["Error", "    at <anonymous>:1:1", "    at /home/user/proj/tests/foo.test.ts:55:10"].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame?.file).toBe("/home/user/proj/tests/foo.test.ts");
	});

	it("returns undefined when no parseable frame exists", () => {
		const stack = "Error\n    not a frame line\n    another non-frame line";
		expect(captureSourceFrame(undefined, stack)).toBeUndefined();
	});

	it("skips node_modules/testurio frames", () => {
		const stack = [
			"Error",
			"    at runner (/proj/node_modules/testurio/dist/runner.js:10:5)",
			"    at /home/user/proj/tests/foo.test.ts:55:10",
		].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame?.file).toBe("/home/user/proj/tests/foo.test.ts");
	});

	it("skips @testurio scoped frames", () => {
		const stack = [
			"Error",
			"    at reporter (/proj/node_modules/@testurio/reporter-allure/dist/x.js:10:5)",
			"    at /home/user/proj/tests/foo.test.ts:55:10",
		].join("\n");
		const frame = captureSourceFrame(undefined, stack);
		expect(frame?.file).toBe("/home/user/proj/tests/foo.test.ts");
	});
});

const frameOf = (line: string) => captureSourceFrame(undefined, `Error\n    ${line}`);

describe("frames of every platform", () => {
	it.each([
		["at file:///Users/a/t.ts:3:4", "/Users/a/t.ts"],
		["at file:///C:/a/t.ts:3:4", "C:\\a\\t.ts"],
		["at C:\\a\\t.ts:3:4", "C:\\a\\t.ts"],
		["at async Object.<anonymous> (C:\\a\\t.ts:3:4)", "C:\\a\\t.ts"],
		["at D:/a/t.ts:3:4", "D:\\a\\t.ts"],
		["at d:\\a/b\\t.ts:3:4", "D:\\a\\b\\t.ts"],
		["at run (D:/my app/t.ts:3:4)", "D:\\my app\\t.ts"],
		["at async run (file:///d:/my%20app/100%25/t.ts:3:4)", "D:\\my app\\100%\\t.ts"],
		["at file://server/my%20app/t.ts:3:4", "\\\\server\\my app\\t.ts"],
		["at async Object.<anonymous> (file:///Users/a/t.ts:3:4)", "/Users/a/t.ts"],
		["at async /Users/a/t.ts:3:4", "/Users/a/t.ts"],
		["at async file:///Users/a/t.ts:3:4", "/Users/a/t.ts"],
		["at file:///Users/a%20b/100%25/t.ts:3:4", "/Users/a b/100%/t.ts"],
		["at run (/Users/a b/t.ts:3:4)", "/Users/a b/t.ts"],
		["at /Users/a%20b/t.ts:3:4", "/Users/a%20b/t.ts"],
	])("T-HOK-30: %s", (line, file) => {
		expect(frameOf(line)).toMatchObject({ file, line: 3, column: 4 });
	});

	it("T-HOK-30: shows a path below the project relative to it", () => {
		const frame = frameOf(`at ${pathToFileURL(join(process.cwd(), "tests/my file.test.ts"))}:3:4`);
		expect(frame && formatSourceFrame(frame)).toBe(`${join("tests", "my file.test.ts")}:3:4`);
	});
});

describe("captureThrowFrame", () => {
	const own = join(process.cwd(), "packages/core/src/components/base/user-function.ts");
	const frameIn = (...lines: string[]) => captureThrowFrame(`Error\n    ${lines.join("\n    ")}`);

	it.each([
		["a path", "at check (/a/t.ts:3:4)", `at callHandler (${own}:1:2)`, "/a/t.ts"],
		[
			"a URL",
			"at file:///Users/a%20b/t.ts:3:4",
			`at async callUser (${pathToFileURL(own).href}:1:2)`,
			"/Users/a b/t.ts",
		],
		[
			"a URL of Windows",
			"at async check (file:///d:/my%20app/t.ts:3:4)",
			"at async awaitHandler (file:///D:/my%20app/node_modules/testurio/dist/index.mjs:1:2)",
			"D:\\my app\\t.ts",
		],
		[
			"a path of Windows",
			"at D:\\my app\\t.ts:3:4",
			"at Client.callUser (D:\\my app\\node_modules\\testurio\\dist\\index.js:1:2)",
			"D:\\my app\\t.ts",
		],
		[
			"a path of Vitest on Windows",
			"at D:/my app/t.ts:3:4",
			"at Module.callUser (D:/my app/node_modules/testurio/dist/index.mjs:1:2)",
			"D:\\my app\\t.ts",
		],
	])("finds the line above the call: %s", (_, line, call, file) => {
		const library = "at equal (file:///D:/my%20app/node_modules/chai/index.js:1:2)";
		const later = "at main (/a/later.ts:5:6)";
		expect(frameIn(library, "at JSON.parse (<anonymous>)", line, call, later)).toMatchObject({
			file,
			line: 3,
			column: 4,
		});
	});

	it.each([
		["without a call", ["at check (/a/t.ts:3:4)", `at declare (${own}:1:2)`]],
		["with a function of the user that has the same name", ["at check (/a/t.ts:3:4)", "at callUser (/a/u.ts:1:2)"]],
		["with a similar name", ["at check (/a/t.ts:3:4)", `at recallUser (${own}:1:2)`]],
		["without a line of the user", ["at query (/a/node_modules/pg/index.js:3:4)", `at callUser (${own}:1:2)`]],
		["with the line of the user below the call", [`at callUser (${own}:1:2)`, "at check (/a/t.ts:3:4)"]],
	])("finds nothing in a stack %s", (_, lines) => {
		expect(frameIn(...lines)).toBeUndefined();
	});
});

describe("pathBelow", () => {
	it.each([
		["D:\\my app", "D:/my app/tests/x.ts", "tests\\x.ts"],
		["d:/my app", "D:\\My App\\tests/x.ts", "tests\\x.ts"],
		["D:\\my app\\x.ts", "d:/my app/x.ts", ""],
		["D:\\my app", "D:/my app 2/x.ts", undefined],
		["D:\\my app", "C:/my app/x.ts", undefined],
		["/my app", "/my app/..x.ts", "..x.ts"],
		["/my app/x.ts", "/my app/x.ts", ""],
		["/my app", "/my app 2/x.ts", undefined],
		["/my app/a", "/my app", undefined],
		[process.cwd(), "webpack://app/./x.ts", undefined],
	])("T-114: from %s to %s", (folder, file, below) => {
		expect(pathBelow(folder, file)).toBe(below);
	});
});

describe("testurio on Windows, not in node_modules", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.doUnmock("node:fs");
		vi.resetModules();
	});

	// Vitest names the files that it has transformed with /, Node names those of ES modules by URLs
	it.each([
		["Vitest", "D:/my app/core/src/expect/source-frame.ts"],
		["CommonJS", "D:\\my app\\core\\dist\\index.js"],
		["ES modules", "file:///d:/my%20app/core/dist/index.mjs"],
	])("T-114: skips its own frames in every form, loaded by %s", async (_, own) => {
		vi.resetModules();
		vi.doMock("node:fs", () => ({ existsSync: (file: string) => file === "D:\\my app\\core\\package.json" }));
		const { prepareStackTrace } = Error;
		Error.prepareStackTrace = () => `Error\n    at findOwnFolders (${own}:1:1)`;
		const loaded = await import("../../packages/core/src/components/base/expect/source-frame").finally(() => {
			Error.prepareStackTrace = prepareStackTrace;
		});
		vi.spyOn(process, "cwd").mockReturnValue("d:\\my app");

		const stack = [
			"Error",
			"    at toBe (D:/my app/core/src/equality.ts:1:2)",
			"    at toBe (d:\\my app\\core\\dist\\index.js:1:2)",
			"    at toBe (file:///D:/my%20app/core/dist/index.mjs:1:2)",
			"    at D:/my app/core/tests/x.test.ts:3:4",
		].join("\n");
		const frame = loaded.captureSourceFrame(undefined, stack);
		expect(frame && loaded.formatSourceFrame(frame)).toBe("core\\tests\\x.test.ts:3:4");
	});
});

describe("frames of testurio", () => {
	it("T-HOK-31: a user file below packages/core/src is no frame of testurio", () => {
		expect(frameOf("at /work/app/packages/core/src/x.ts:3:4")?.file).toBe("/work/app/packages/core/src/x.ts");
	});

	const core = join(process.cwd(), "packages/core");
	it.each([
		["this repository", join(core, "src/execution/test-case.ts")],
		["a link of pnpm", join(core, "dist/index.mjs")],
		["a link of pnpm as URL", pathToFileURL(join(core, "dist/index.mjs")).href],
		["node_modules", "/proj/node_modules/testurio/dist/index.js"],
		["node_modules on Windows", "file:///C:/proj/node_modules/testurio/dist/index.mjs"],
	])("T-HOK-31: skips testurio itself in %s", (_, file) => {
		expect(frameOf(`at run (${file}:1:2)`)).toBeUndefined();
	});
});

describe("formatSourceFrame", () => {
	it("formats relative paths when file is under cwd", () => {
		const cwd = process.cwd();
		const f: SourceFrame = { file: `${cwd}/tests/foo.test.ts`, line: 42, column: 21 };
		expect(formatSourceFrame(f)).toBe(`${join("tests", "foo.test.ts")}:42:21`);
	});

	it("preserves absolute paths when file is outside cwd", () => {
		const f: SourceFrame = { file: "/elsewhere/x.ts", line: 1, column: 2 };
		expect(formatSourceFrame(f)).toBe("/elsewhere/x.ts:1:2");
	});
});
