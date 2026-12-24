/**
 * source-frame unit tests
 *
 * Tests for the zero-dep V8 stack frame parser used by the expect API.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import {
	captureSourceFrame,
	formatSourceFrame,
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
		expect(frame && formatSourceFrame(frame)).toBe("tests/my file.test.ts:3:4");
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
		expect(formatSourceFrame(f)).toBe("tests/foo.test.ts:42:21");
	});

	it("preserves absolute paths when file is outside cwd", () => {
		const f: SourceFrame = { file: "/elsewhere/x.ts", line: 1, column: 2 };
		expect(formatSourceFrame(f)).toBe("/elsewhere/x.ts:1:2");
	});
});
