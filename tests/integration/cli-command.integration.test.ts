/**
 * The testurio command: exit code, what it prints and what it writes.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "tsup";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import packageJson from "../../packages/cli/package.json";

const CLI_DIR = path.resolve(__dirname, "../../packages/cli");
// Below packages/cli, so that the command finds its dependencies
const TEMP_DIR = path.join(CLI_DIR, "node_modules/.testurio-cli-command");
const BIN = path.join(TEMP_DIR, "bin/bin.js");
const WORK_DIR = path.join(TEMP_DIR, "work");

const API = `openapi: 3.0.3
info: { title: T, version: "1" }
paths:
  /a: { get: { operationId: getA, responses: { "200": { description: ok } } } }
`;
const PROTO = `syntax = "proto3";
message M { int32 a = 1; }
service S { rpc Get (M) returns (M); }
`;

interface Outcome {
	code: number | null;
	stdout: string;
	stderr: string;
}

function testurio(...args: string[]): Promise<Outcome> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [BIN, ...args], {
			cwd: WORK_DIR,
			env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined },
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

async function write(name: string, content: string): Promise<void> {
	const file = path.join(WORK_DIR, name);
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, content, "utf-8");
}

async function generatedFiles(): Promise<string[]> {
	const entries = await readdir(WORK_DIR, { recursive: true });
	return entries.filter((entry) => entry.endsWith(".ts")).sort();
}

/** The first line of an error of the command. */
function expectError(outcome: Outcome, code: string, text: string | RegExp): void {
	expect(outcome.code).toBe(1);
	expect(outcome.stderr.startsWith(`error [${code}]: `), outcome.stderr).toBe(true);
	expect(outcome.stderr).toMatch(text);
	expect(outcome.stderr).not.toContain("[object Object]");
	expect(outcome.stderr).not.toContain("likely a bug");
}

describe("testurio command", () => {
	beforeAll(async () => {
		await rm(TEMP_DIR, { recursive: true, force: true });
		await build({
			entry: [path.join(CLI_DIR, "src/bin.ts")],
			outDir: path.dirname(BIN),
			tsconfig: path.join(CLI_DIR, "tsconfig.json"),
			format: ["cjs"],
			skipNodeModulesBundle: true,
			config: false,
			silent: true,
		});
	});

	beforeEach(async () => {
		await rm(WORK_DIR, { recursive: true, force: true });
		await mkdir(WORK_DIR, { recursive: true });
	});

	afterAll(() => rm(TEMP_DIR, { recursive: true, force: true }));

	it("T-CLI-11 prints the version of the package", async () => {
		expect(await testurio("--version")).toEqual({ code: 0, stdout: `${packageJson.version}\n`, stderr: "" });
	});

	describe("output levels", () => {
		it("T-CLI-12 --quiet prints nothing when all is well", async () => {
			await write("api.yaml", API);
			await write("s.proto", PROTO);
			expect(await testurio("generate", "api.yaml", "s.proto", "--quiet")).toEqual({ code: 0, stdout: "", stderr: "" });
			expect(await generatedFiles()).toEqual(["api.schema.ts", "s.schema.ts"]);
		});

		it("T-CLI-12 --quiet prints only the error", async () => {
			await write("api.yaml", "a: 1\n");
			const outcome = await testurio("generate", "api.yaml", "--quiet");
			expectError(outcome, "CLI_INVALID_SPEC", "api.yaml");
			expect(outcome.stdout).toBe("");
			expect(outcome.stderr.match(/error/g)).toHaveLength(1);
		});

		it("T-CLI-12 --verbose adds debug lines and the default does not have them", async () => {
			await write("api.yaml", API);
			const normal = await testurio("generate", "api.yaml");
			expect(normal.stdout).toContain("Generated: ");
			expect(normal.stdout).not.toContain("Found 1 operations");
			expect(normal.stdout).not.toContain("orval");
			const verbose = await testurio("generate", "api.yaml", "--verbose");
			expect(verbose.stdout).toContain("[openapi] Found 1 operations");
			expect(verbose.stdout).toContain("orval");
		});
	});

	describe("invalid documents", () => {
		it.each([
			["a.json", '{"a":1}', /a\.json[\s\S]*no openapi field/],
			["empty.yaml", "", /empty\.yaml[\s\S]*file is empty/],
			["list.yaml", "- a\n- b\n", /list\.yaml[\s\S]*list/],
			[
				"swagger.json",
				'{"swagger":"2.0","info":{"title":"T","version":"1"},"paths":{}}',
				/swagger\.json[\s\S]*Swagger 2\.0/,
			],
			[
				"param.yaml",
				API.replace("/a:", "/a/{id}/{other}:").replace(
					"get: {",
					"get: { parameters: [{ name: id, in: path, required: true, schema: { type: string } }],"
				),
				/param\.yaml[\s\S]*GET \/a\/\{id\}\/\{other\}: path parameter "other" is not declared/,
			],
			[
				"pattern.yaml",
				API.replace(
					"{ description: ok }",
					'{ description: ok, content: { application/json: { schema: { type: string, pattern: "(" } } } }'
				),
				/pattern\.yaml[\s\S]*pattern/,
			],
		])("T-CLI-13 refuses %s and says why", async (name, content, text) => {
			await write(name, content);
			const outcome = await testurio("generate", name);
			expectError(outcome, "CLI_INVALID_SPEC", text);
			expect(outcome.stderr).toContain("Invalid OpenAPI spec.");
			expect(await generatedFiles()).toEqual([]);
		});
	});

	describe("inputs and config", () => {
		it("T-CLI-14 names file and line of a broken .proto", async () => {
			await write("broken.proto", 'syntax = "proto3";\n\nmessage {\n');
			expectError(
				await testurio("generate", "broken.proto"),
				"CLI_PARSE",
				/Failed to parse Protobuf at .*broken\.proto:3\n/
			);
		});

		it("T-CLI-14 names the file whose import is missing", async () => {
			await write("main.proto", `import "lib/part.proto";\n${PROTO}`.replace(/^(import.*\n)(syntax.*\n)/, "$2$1"));
			await write("lib/part.proto", 'syntax = "proto3";\nimport "nope.proto";\n');
			expectError(
				await testurio("generate", "main.proto"),
				"CLI_PARSE",
				/Failed to parse Protobuf at .*lib[/\\]part\.proto\n.*"nope\.proto"/
			);
		});

		it("T-CLI-14 names a type that does not exist", async () => {
			await write(
				"type.proto",
				'syntax = "proto3";\nmessage M { Missing a = 1; }\nservice S { rpc Get (M) returns (M); }\n'
			);
			expectError(await testurio("generate", "type.proto"), "CLI_PARSE", /type\.proto[\s\S]*Missing/);
		});

		it.each(["missing.yaml", "missing.proto"])("T-CLI-14 refuses the missing input %s", async (name) => {
			expectError(await testurio("generate", name), "CLI_INPUT", `Cannot read input "${name}": file not found.`);
		});

		it("T-CLI-14 refuses an unknown extension and an empty directory", async () => {
			await write("x.txt", "text");
			expectError(await testurio("generate", "x.txt"), "CLI_INPUT", 'Cannot read input "x.txt"');
			await mkdir(path.join(WORK_DIR, "none"));
			expectError(await testurio("generate", "none"), "CLI_INPUT", 'Cannot read input "none"');
		});

		it("T-CLI-14 refuses a config that does not exist or is wrong", async () => {
			expectError(
				await testurio("generate", "--config", "nope.ts"),
				"CLI_CONFIG",
				/nope\.ts: .*not found[\s\S]*testurio init/
			);
			expectError(await testurio("generate"), "CLI_CONFIG", /no config file[\s\S]*testurio init/i);
			await write("testurio.config.json", "{");
			expectError(await testurio("generate"), "CLI_CONFIG", "testurio.config.json: ");
			await write(
				"testurio.config.json",
				JSON.stringify({ generate: { sources: [{ input: "a.yaml", options: { operationsMap: "yes" } }] } })
			);
			expectError(await testurio("generate"), "CLI_CONFIG", "generate.sources.0.options.operationsMap");
			const options = { errorSchemaName: "apiErrorSchema" };
			await write("testurio.config.json", JSON.stringify({ generate: { sources: [{ input: "a.yaml", options }] } }));
			expectError(
				await testurio("generate"),
				"CLI_CONFIG",
				/generate\.sources\.0\.options: Unrecognized key: "errorSchemaName"/
			);
			await write("testurio.config.json", JSON.stringify({ generate: { sources: [{ inptu: "a.yaml" }] } }));
			expectError(await testurio("generate"), "CLI_CONFIG", "generate.sources.0.input");
		});
	});

	describe("outputs", () => {
		it("T-CLI-15 refuses two inputs with one output", async () => {
			await write("a/x.yaml", API);
			await write("b/x.yaml", API);
			const outcome = await testurio("generate", "a/x.yaml", "b/x.yaml", "-o", "out");
			expectError(outcome, "CLI_OUTPUT", /Cannot write out[/\\]x\.schema\.ts: .*a[/\\]x\.yaml.*b[/\\]x\.yaml/);
			expect(await readdir(WORK_DIR)).toEqual(["a", "b"]);
		});

		it("T-CLI-15 refuses a file as output of two inputs", async () => {
			await write("x.yaml", API);
			await write("y.yaml", API);
			await write("out.ts", "mine");
			expectError(
				await testurio("generate", "x.yaml", "y.yaml", "-o", "out.ts"),
				"CLI_OUTPUT",
				"Cannot write out.ts: "
			);
			expect(await readFile(path.join(WORK_DIR, "out.ts"), "utf-8")).toBe("mine");
			expect(await generatedFiles()).toEqual(["out.ts"]);
		});

		it.skipIf(process.getuid?.() === 0)("T-CLI-15 writes nothing when one directory is read-only", async () => {
			await write("free/x.yaml", API);
			await write("locked/y.yaml", API);
			const locked = path.join(WORK_DIR, "locked");
			await chmod(locked, 0o555);
			try {
				const outcome = await testurio("generate", "free/x.yaml", "locked/y.yaml");
				expectError(outcome, "CLI_OUTPUT", /Cannot write .*locked[/\\]y\.schema\.ts: /);
				expect(await generatedFiles()).toEqual([]);
			} finally {
				await chmod(locked, 0o755);
			}
		});

		it("T-CLI-17 writes the other sources when one fails", async () => {
			await write("one.yaml", API);
			await write("two.yaml", "a: 1\n");
			await write("three.proto", PROTO);
			await write(
				"testurio.config.json",
				JSON.stringify({
					generate: { sources: [{ input: "one.yaml" }, { input: "two.yaml" }, { input: "three.proto" }] },
				})
			);
			const outcome = await testurio("generate");
			expectError(outcome, "CLI_INVALID_SPEC", /1 of 3 sources failed: .*two\.yaml/);
			expect(await generatedFiles()).toEqual(["one.schema.ts", "three.schema.ts"]);
		});

		it("T-CLI-18 writes the same bytes for the same input", async () => {
			await write("api.yaml", API);
			await write("s.proto", PROTO);
			const read = (name: string) => readFile(path.join(WORK_DIR, name), "utf-8");
			await testurio("generate", "api.yaml", "s.proto");
			const first = [await read("api.schema.ts"), await read("s.schema.ts")];
			await testurio("generate", "api.yaml", "s.proto");
			expect([await read("api.schema.ts"), await read("s.schema.ts")]).toEqual(first);
			expect(first[0]).toContain("Source: api.yaml");
			expect(first[0]).not.toContain(String(new Date().getFullYear()));
		});
	});

	it("T-CLI-14 init creates a config and keeps an existing one", async () => {
		expect((await testurio("init")).code).toBe(0);
		expect(existsSync(path.join(WORK_DIR, "testurio.config.ts"))).toBe(true);
		await write("testurio.config.ts", "mine");
		expect((await testurio("init")).code).toBe(0);
		expect(await readFile(path.join(WORK_DIR, "testurio.config.ts"), "utf-8")).toBe("mine");
	});
});
