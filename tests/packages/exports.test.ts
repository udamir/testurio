/**
 * The entry testurio/extend of the packed core, as a project that installs it sees it (pnpm build).
 */

import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkBuilt } from "../helpers/run-vitest";

const run = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(ROOT_DIR, "temp", `exports-${process.pid}`);

const VALUES = ["defineComponent", "event", "isSecretField", "moduleError", "timeLimit", "withSteps"];
/** The public types of the design that a module or a user can name */
const TYPES = [
	"Component",
	"ComponentDefinition",
	"Decide",
	"EventOptions",
	"EventType",
	"HookOptions",
	"HookSteps",
	"HttpServiceOfSchema",
	"MessageOf",
	"MessageSteps",
	"ModuleContext",
	"Outcome",
	"ResultSteps",
	"SchemaOption",
	"SecretOption",
	"StepMaker",
	"StepRun",
	"TestCaseRef",
	"TimeLimit",
	"TransformHttpService",
	"WaitOptions",
	"WithSteps",
];

/** An error has the output of the command */
async function runIn(cwd: string, command: string, ...args: string[]): Promise<string> {
	try {
		return (await run(command, args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
	} catch (error) {
		if (!(error instanceof Error && "stdout" in error && "stderr" in error)) throw error;
		throw new Error(`${command} ${args.join(" ")} failed:\n${error.stdout}\n${error.stderr}`);
	}
}

beforeAll(async () => {
	checkBuilt(["core"]);
	const root = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
	mkdirSync(DIR, { recursive: true });
	await runIn(path.join(ROOT_DIR, "packages/core"), "pnpm", "pack", "--pack-destination", DIR);
	const archive = readdirSync(DIR).find((file) => file.endsWith(".tgz"));
	const dependencies = { testurio: `file:./${archive}`, "@types/node": root.devDependencies["@types/node"] };
	writeFileSync(path.join(DIR, "package.json"), JSON.stringify({ name: "kit-user", private: true, dependencies }));
	await runIn(DIR, "pnpm", "install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline");
}, 180_000);

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

describe("T-25: testurio/extend of the packed core", () => {
	it.each([
		["an ES module", ["--input-type=module", "-e"], 'const found = await import("testurio/extend");'],
		["CommonJS", ["-e"], 'const found = require("testurio/extend");'],
	])("T-25: %s gets its names, no others", async (_, args, load) => {
		const script = `${load} console.log(JSON.stringify(Object.keys(found)));`;

		const names: string[] = JSON.parse(await runIn(DIR, process.execPath, ...args, script));

		expect(names.sort()).toEqual(VALUES);
	});

	it.each([
		["an ES module", ["--input-type=module", "-e"], 'const { answerWork } = await import("testurio");'],
		["CommonJS", ["-e"], 'const { answerWork } = require("testurio");'],
	])("T-25: %s gets answerWork() from testurio", async (_, args, load) => {
		const script = `${load} console.log(typeof answerWork);`;

		expect((await runIn(DIR, process.execPath, ...args, script)).trim()).toBe("function");
	});

	it.each([
		"typescript-5",
		"typescript-6",
		"typescript",
	])("T-25: a module with declarations compiles in both formats with %s", { timeout: 120_000 }, async (compiler) => {
		// A component that is exported: every type of its declaration has to be one that the entry exports
		const files = ["module.mts", "module.cts"];
		const types = [
			`export type { ${TYPES.join(", ")} } from "testurio/extend";`,
			'export type { AnswerWork } from "testurio";',
			"",
		].join("\n");
		for (const file of files) cpSync(path.join(ROOT_DIR, "tests/kit/server.ts"), path.join(DIR, file));
		writeFileSync(path.join(DIR, "names.mts"), types);
		writeFileSync(path.join(DIR, "names.cts"), types);
		const compilerOptions = {
			target: "es2024",
			module: "NodeNext",
			strict: true,
			types: ["node"],
			declaration: true,
			emitDeclarationOnly: true,
			outDir: `out-${compiler}`,
		};
		const project = `tsconfig.${compiler}.json`;
		writeFileSync(
			path.join(DIR, project),
			JSON.stringify({ compilerOptions, files: [...files, "names.mts", "names.cts"] })
		);

		await runIn(DIR, process.execPath, path.join(ROOT_DIR, "node_modules", compiler, "bin/tsc"), "-p", project);

		const emitted = readFileSync(path.join(DIR, `out-${compiler}`, "module.d.mts"), "utf8");
		expect(emitted).not.toContain("testurio/dist");
	});
});
