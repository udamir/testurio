/**
 * Config files of the testurio command: file types, module types of the project, TypeScript and mistakes.
 */

import { execFile } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "tsup";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const CLI_DIR = path.resolve(import.meta.dirname, "../../packages/cli");
// Below packages/cli, so that the package finds its dependencies. Node.js runs no TypeScript below node_modules.
const TEMP_DIR = path.join(CLI_DIR, "temp/cli-config");
const PACKAGE_DIR = path.join(TEMP_DIR, "node_modules/@testurio/cli");
const WORK_DIR = path.join(TEMP_DIR, "work");
const WITHOUT_TYPESCRIPT = path.join(TEMP_DIR, "without-typescript.mjs");
const WITH_TYPESCRIPT_5 = path.join(TEMP_DIR, "with-typescript-5.mjs");

const API = `openapi: 3.0.3
info: { title: T, version: "1" }
paths:
  /a: { get: { operationId: getA, responses: { "200": { description: ok } } } }
`;
const CONFIG = '{ generate: { sources: [{ input: "api.yaml" }] } }';
const WITH_ENUM = `enum Api { Path = "api.yaml" }
export default { generate: { sources: [{ input: Api.Path }] } };
`;
const TYPES = ["module", "commonjs", undefined] as const;

interface Outcome {
	code: number;
	stdout: string;
	stderr: string;
}

async function node(...args: string[]): Promise<Outcome> {
	const env = { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, NODE_OPTIONS: undefined };
	try {
		return { code: 0, ...(await promisify(execFile)(process.execPath, args, { cwd: WORK_DIR, env })) };
	} catch (error) {
		if (!(error instanceof Error && "code" in error && "stdout" in error && "stderr" in error)) throw error;
		return { code: Number(error.code), stdout: String(error.stdout), stderr: String(error.stderr) };
	}
}

const BIN = path.join(PACKAGE_DIR, "bin.js");
const generate = (...args: string[]) =>
	node("--import", pathToFileURL(WITH_TYPESCRIPT_5).href, BIN, "generate", ...args);
const generateWithoutTypeScript = (...args: string[]) =>
	node("--import", pathToFileURL(WITHOUT_TYPESCRIPT).href, BIN, "generate", ...args);

async function write(name: string, content: string): Promise<void> {
	const file = path.join(WORK_DIR, name);
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, content, "utf-8");
}

const writeProject = (type: (typeof TYPES)[number]) => write("package.json", JSON.stringify({ name: "project", type }));

/** Without a warning, and without temporary files */
async function expectGenerated(outcome: Outcome): Promise<void> {
	expect(outcome).toMatchObject({ code: 0, stderr: "" });
	const files = await readdir(WORK_DIR);
	expect(files).toContain("api.schema.ts");
	expect(files.filter((file) => /\.ts\..*js$/.test(file))).toEqual([]);
}

function expectConfigError({ code, stderr }: Outcome, file: string, ...texts: string[]): void {
	expect(code).toBe(1);
	expect(stderr.startsWith(`error [CLI_CONFIG]: ${path.join(WORK_DIR, file)}: `), stderr).toBe(true);
	for (const text of texts) expect(stderr).toContain(text);
	expect(stderr).not.toContain("likely a bug");
	// The name of a temporary file
	expect(stderr).not.toMatch(/\.ts\.[\da-f-]+\.mjs/);
}

describe("config of the testurio command", () => {
	beforeAll(async () => {
		await rm(TEMP_DIR, { recursive: true, force: true });
		await build({
			entry: [path.join(CLI_DIR, "src/bin.ts"), path.join(CLI_DIR, "src/index.ts")],
			outDir: PACKAGE_DIR,
			tsconfig: path.join(CLI_DIR, "tsconfig.json"),
			format: ["cjs"],
			skipNodeModulesBundle: true,
			config: false,
			silent: true,
		});
		await writeFile(path.join(PACKAGE_DIR, "package.json"), '{ "name": "@testurio/cli", "main": "index.js" }');
		const replaceTypeScript = (file: string, name: string, parentURL: string) =>
			writeFile(
				file,
				`import { registerHooks } from "node:module";
registerHooks({
	resolve: (name, context, next) =>
		name === "typescript" ? next("${name}", { ...context, parentURL: "${parentURL}" }) : next(name, context),
});`
			);
		// The repository has TypeScript 7, so the import must start where nothing is installed
		await replaceTypeScript(WITHOUT_TYPESCRIPT, "typescript", "file:///nowhere/x.js");
		await replaceTypeScript(WITH_TYPESCRIPT_5, "typescript-5", import.meta.url);
	});

	beforeEach(async () => {
		await rm(WORK_DIR, { recursive: true, force: true });
		await write("api.yaml", API);
	});

	afterAll(() => rm(TEMP_DIR, { recursive: true, force: true }));

	describe.each(TYPES)("in a project of type %s", (type) => {
		beforeEach(() => writeProject(type));

		it("T-CLI-19 loads testurio.config.ts without the typescript package", async () => {
			await write(
				"testurio.config.ts",
				`import { type ConfigInput, defineConfig } from "@testurio/cli";
import type { Unknown } from "./no-such-file";
const config: ConfigInput = ${CONFIG};
export default defineConfig(config satisfies Unknown | ConfigInput);
`
			);
			await expectGenerated(await generateWithoutTypeScript());
		});

		it("T-CLI-19 loads the config that init creates", async () => {
			await node(BIN, "init");
			await write("api/openapi.yaml", API);
			await write(
				"proto/service.proto",
				'syntax = "proto3";\nmessage M { int32 a = 1; }\nservice S { rpc Get (M) returns (M); }\n'
			);
			expect(await generateWithoutTypeScript()).toMatchObject({ code: 0, stderr: "" });
			expect(await readdir(path.join(WORK_DIR, "api"))).toContain("openapi.schema.ts");
			expect(await readdir(path.join(WORK_DIR, "proto"))).toContain("service.schema.ts");
		});

		it("T-CLI-19 loads a config that imports another TypeScript file", async () => {
			await write("shared.mts", 'export const input: string = "api.yaml";');
			await write(
				"testurio.config.ts",
				'import { input } from "./shared.mts";\nexport default { generate: { sources: [{ input }] } };'
			);
			await expectGenerated(await generateWithoutTypeScript());
		});

		it("T-CLI-20 TypeScript 5 compiles what Node.js refuses", async () => {
			await write("testurio.config.ts", WITH_ENUM);
			await expectGenerated(await generate());
			await rm(path.join(WORK_DIR, "api.schema.ts"));
			// Node.js does not see that both imports are types
			await write("types.ts", "export type Text = string;");
			await write(
				"testurio.config.ts",
				`import { ConfigInput, defineConfig } from "@testurio/cli";
import { Text } from "./types";
const input: Text = "api.yaml";
const config: ConfigInput = { generate: { sources: [{ input }] } };
export default defineConfig(config);
`
			);
			await expectGenerated(await generate());
		});
	});

	it.each([
		["module", "testurio.config.js", `export default ${CONFIG};`],
		["commonjs", "testurio.config.js", `module.exports = ${CONFIG};`],
		["commonjs", "testurio.config.mjs", `export default ${CONFIG};`],
		["module", "testurio.config.cjs", `module.exports = ${CONFIG};`],
		["module", "testurio.config.json", '{ "generate": { "sources": [{ "input": "api.yaml" }] } }'],
		["module", "testurio.config.yaml", "generate: { sources: [{ input: api.yaml }] }"],
		["module", "testurio.config.yml", "generate: { sources: [{ input: api.yaml }] }"],
	] as const)("T-CLI-19 in a project of type %s loads %s", async (type, name, content) => {
		await writeProject(type);
		await write(name, content);
		await expectGenerated(await generateWithoutTypeScript());
	});

	it("T-CLI-19 loads --config from a path that a URL must escape", async () => {
		await write("my #1 configs/100% ä.ts", 'export default { generate: { sources: [{ input: "../api.yaml" }] } };');
		await expectGenerated(await generateWithoutTypeScript("--config", "my #1 configs/100% ä.ts"));
	});

	it("T-CLI-19 loadConfig() sees a change of the file", async () => {
		await write("testurio.config.ts", "export default {};");
		await write(
			"twice.mjs",
			`import { writeFileSync } from "node:fs";
import { loadConfig } from "@testurio/cli";
const first = await loadConfig("testurio.config.ts");
writeFileSync("testurio.config.ts", ${JSON.stringify(`export default ${CONFIG};`)});
const second = await loadConfig("testurio.config.ts");
console.log(first.config.generate === undefined, second.config.generate.sources.length);
`
		);
		expect(await node(path.join(WORK_DIR, "twice.mjs"))).toEqual({ code: 0, stdout: "true 1\n", stderr: "" });
	});

	describe("mistakes", () => {
		it("T-CLI-20 without TypeScript an enum is an error with the reason and the fix", async () => {
			await write("testurio.config.ts", WITH_ENUM);
			expectConfigError(
				await generateWithoutTypeScript(),
				"testurio.config.ts",
				"TypeScript enum is not supported",
				`at ${path.join(WORK_DIR, "testurio.config.ts")}:1\n`,
				"install TypeScript 5 or 6"
			);
		});

		it("T-CLI-21 names file and line of a syntax error, also in an imported file", async () => {
			await write("testurio.config.ts", "const a: number = 1;\nexport default { generate: [ };\n");
			const place = `at ${path.join(WORK_DIR, "testurio.config.ts")}:2\n`;
			for (const run of [generate, generateWithoutTypeScript]) {
				const outcome = await run();
				expectConfigError(outcome, "testurio.config.ts", "Expression expected", place);
				expect(outcome.stderr).not.toContain("install TypeScript");
			}
			await write("shared.mts", "\n\nexport const a: = 1;\n");
			await write("testurio.config.ts", 'export { a as default } from "./shared.mts";\n');
			expectConfigError(await generate(), "testurio.config.ts", `at ${path.join(WORK_DIR, "shared.mts")}:3\n`);
		});

		it("T-CLI-21 shows what the config throws, and runs it once", async () => {
			await write(
				"testurio.config.ts",
				'const text: string = "no token";\nconsole.log("run");\nthrow new Error(text);\n'
			);
			const outcome = await generate();
			expectConfigError(outcome, "testurio.config.ts", "no token");
			expect(outcome.stdout).toBe("run\n");
		});

		it("T-CLI-21 shows both errors if the compiled config fails as well", async () => {
			await write("testurio.config.ts", `${WITH_ENUM}throw new Error("no token");\n`);
			expectConfigError(await generate(), "testurio.config.ts", "TypeScript enum is not supported", "no token");
		});

		it.each([
			['import a from "no-such-package";\nexport default a;', "Cannot find package 'no-such-package'"],
			['import { a } from "./no-such-file.ts";\nexport default a;', "no-such-file.ts"],
			['import { defineConfg } from "@testurio/cli";\nexport default defineConfg({});', "'defineConfg'"],
		])("T-CLI-21 names what is missing: %s", async (content, text) => {
			await write("testurio.config.ts", content);
			for (const run of [generate, generateWithoutTypeScript]) {
				const outcome = await run();
				expectConfigError(outcome, "testurio.config.ts", text);
				expect(outcome.stderr.split(text)).toHaveLength(2);
			}
		});
	});
});
