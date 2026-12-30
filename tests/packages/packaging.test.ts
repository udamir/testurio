/**
 * Packs the built packages (pnpm build), and uses the archives like a project that installs them from npm.
 */

import { execFile } from "node:child_process";
import { cpSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SmokeOutput } from "../fixtures/packages/smoke";
import { NOT_STRICT, REGISTRIES } from "../helpers/mq-registry";
import { checkBuilt, cleanEnv } from "../helpers/run-vitest";

const run = promisify(execFile);

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
/** Below temp/ of the repository, which git ignores */
const WORK_DIR = path.join(ROOT_DIR, "temp", `packages-${process.pid}`);
const ARCHIVES_DIR = path.join(WORK_DIR, "archives");
const folders = globSync("packages/*/package.json", { cwd: ROOT_DIR }).map((file) => path.dirname(file));

interface Manifest {
	name: string;
	version: string;
	devDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

function manifestOf(folder: string, root = ROOT_DIR): Manifest {
	return JSON.parse(readFileSync(path.join(root, folder, "package.json"), "utf-8"));
}

/** The archive that `pnpm pack` writes for a package */
function archiveOf(folder: string): string {
	const { name, version } = manifestOf(folder);
	return path.join(ARCHIVES_DIR, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);
}

/** Runs a command of a development dependency, or pnpm itself; an error has the output of the command */
async function runIn(cwd: string, command: string, ...args: string[]): Promise<string> {
	const bin = command === "pnpm" ? command : path.join(ROOT_DIR, "node_modules/.bin", command);
	try {
		return (await run(bin, args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
	} catch (error) {
		if (!(error instanceof Error && "stdout" in error && "stderr" in error)) throw error;
		throw new Error(`${command} ${args.join(" ")} failed:\n${error.stdout}\n${error.stderr}`);
	}
}

/** They import only the packages, so they compile in every project */
const TYPE_TESTS = [
	"mq-types.test.ts",
	"mq-patterns.test.ts",
	"mq-adapters.test.ts",
	"wait-order.test.ts",
	"http-body-types.test.ts",
	"service-forms.test.ts",
	"service-steps.test.ts",
	"validate-types.test.ts",
	"wire-types.test.ts",
	// The two keep their place in the project: the types of the kit and a module that they import
	"types/extend-types.test.ts",
	"kit/server.ts",
	"types/extend-connections-types.test.ts",
	"kit/async-server.ts",
	"kit/client.ts",
	"kit/rest.ts",
	"types/extend-steps-types.test.ts",
	"kit/terminal.ts",
	"kit/with-login.ts",
];
const FIXTURES = ["smoke.ts", "builders.ts", "users.test.ts", "vitest.config.ts"];

function tsconfigOf(files: string[], strict = true): string {
	const compilerOptions = {
		target: "es2024",
		module: "NodeNext",
		strict,
		sourceMap: false,
		types: ["node"],
	};
	return JSON.stringify({ compilerOptions, files });
}

/** A project that has the archives installed */
async function createProject(name: string, type: "module" | "commonjs", archives: string[]): Promise<string> {
	const dir = path.join(WORK_DIR, name);
	mkdirSync(dir, { recursive: true });
	const dependencies = {
		"@types/node": manifestOf(".").devDependencies?.["@types/node"],
		...Object.fromEntries(folders.map((folder, index) => [manifestOf(folder).name, `file:${archives[index]}`])),
		playwright: manifestOf(".").devDependencies?.playwright,
		vitest: manifestOf(".").devDependencies?.vitest,
		zod: manifestOf(".").devDependencies?.zod,
	};
	writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, private: true, type, dependencies }));
	writeFileSync(path.join(dir, "tsconfig.json"), tsconfigOf(FIXTURES));
	for (const file of FIXTURES) cpSync(path.join(ROOT_DIR, "tests/fixtures/packages", file), path.join(dir, file));
	await runIn(dir, "pnpm", "install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline");
	return dir;
}

/** The output of Vitest in a project. It ends with an error, because a test fails on purpose. */
async function runTests(dir: string): Promise<string> {
	cpSync(path.join(ROOT_DIR, "tests/fixtures/packages/users.test.ts"), path.join(dir, "users.test.ts"));
	const vitest = path.join(dir, "node_modules/vitest/vitest.mjs");
	const env = { ...cleanEnv(), NO_COLOR: "1" };
	const args = [vitest, "run", "users.test.ts"];
	const failed = await run(process.execPath, args, { cwd: dir, env }).then(
		() => undefined,
		(error: unknown) => error
	);
	if (!(failed instanceof Error && "stdout" in failed && "stderr" in failed)) throw new Error("No test has failed");
	return `${failed.stdout}${failed.stderr}`;
}

async function runSmoke(dir: string): Promise<SmokeOutput> {
	const { stdout } = await run(process.execPath, ["smoke.js"], { cwd: dir, timeout: 30_000 });
	return JSON.parse(stdout);
}

/** Runs builders.ts, or what a compiler has made of it: every builder is a class, and its steps are instances of it */
async function expectBuilders(dir: string, file: string): Promise<void> {
	const { stdout } = await run(process.execPath, [file], { cwd: dir, timeout: 30_000 });
	const found: Record<string, boolean> = JSON.parse(stdout);
	expect(Object.keys(found)).toHaveLength(16);
	expect(Object.entries(found).filter(([, isInstance]) => !isInstance)).toEqual([]);
}

beforeAll(async () => {
	mkdirSync(ARCHIVES_DIR, { recursive: true });
	checkBuilt(folders.map((folder) => path.basename(folder)));
	await runIn(ROOT_DIR, "pnpm", "--recursive", "--filter", "./packages/*", "pack", "--pack-destination", ARCHIVES_DIR);
}, 180_000);

afterAll(() => rmSync(WORK_DIR, { recursive: true, force: true }));

describe("Packed packages", () => {
	it.each(folders)("T-PKG-01: publint and attw find nothing in %s", { timeout: 60_000 }, async (folder) => {
		await runIn(ROOT_DIR, "publint", "run", archiveOf(folder), "--strict");
		// Vitest 5 is an ES module, so the package for it is one too
		const profile = folder === "packages/vitest" ? ["--profile", "esm-only"] : [];
		await runIn(ROOT_DIR, "attw", archiveOf(folder), ...profile);
	});

	it.each(["module", "commonjs"] as const)("T-PKG-02: compile and run in a project of type %s", {
		timeout: 180_000,
	}, async (type) => {
		const dir = await createProject(type, type, folders.map(archiveOf));
		await runIn(dir, "tsc");
		// The repository uses TypeScript 7, users may still have TypeScript 5
		await runIn(dir, "../typescript-5/bin/tsc", "--noEmit");
		const output = await runSmoke(dir);

		expect(output).toMatchObject({ missing: [] });
		expect(output.http).toBeUndefined();
		expect(output.ws).toBeUndefined();
		// T-PKG-04: without helpers of the compiler between the handler and its caller
		const frames = output.stack.filter((line) => line.startsWith("    at "));
		expect(frames.slice(0, 5).join("\n")).toContain(path.join(dir, "smoke.js"));
		// The bundler must not rename classes: errors have their names
		expect(output.stack.join("\n")).toContain('of Server "server"');
		await expectBuilders(dir, "builders.js");
		// T-54
		const tests = await runTests(dir);
		expect(tests).toContain("✓ users.test.ts > Users > Get user");
		expect(tests).toContain("✓ users.test.ts > Existing > Empty");
		expect(tests).toContain("× users.test.ts > Users > Fails");
		expect(tests).toContain("AssertionFailedError: Assertion failed: has the id");
		// Only the line of the user, no frame of the packages
		expect(tests.match(/^ ❯ .*$/gm)).toEqual([expect.stringMatching(/^ ❯ users\.test\.ts:44:\d+$/)]);

		expect(tests).toContain("     ✗ 3 Handle response for getUser");
		const allure = readdirSync(path.join(dir, "allure"));
		expect(allure.filter((file) => file.endsWith("-result.json"))).toHaveLength(3);
		expect(allure.filter((file) => file.endsWith("-container.json"))).toHaveLength(2);

		expect(await runIn(dir, "pnpm", "exec", "testurio", "--version")).toBe(`${manifestOf("packages/cli").version}\n`);
		// Without Biome, which only the repository has
		cpSync(path.join(ROOT_DIR, "tests/fixtures/petstore.yaml"), path.join(dir, "petstore.yaml"));
		await runIn(dir, "pnpm", "exec", "testurio", "generate", "petstore.yaml");
		expect(readFileSync(path.join(dir, "petstore.schema.ts"), "utf-8")).toContain("z.object(");
	});

	describe.each(["module", "commonjs"] as const)("Types in a project of type %s", (type) => {
		const dir = path.join(WORK_DIR, `types-${type}`);
		const compilers = ["typescript-5", "typescript-6", "typescript"];

		beforeAll(async () => {
			await createProject(`types-${type}`, type, folders.map(archiveOf));
			for (const name of TYPE_TESTS) {
				const folder = name.includes("/") ? "tests" : "tests/types";
				cpSync(path.join(ROOT_DIR, folder, name), path.join(dir, name));
			}
			cpSync(path.join(ROOT_DIR, "tests/types/mq-registry"), dir, { recursive: true });
			cpSync(path.join(ROOT_DIR, "tests/fixtures/packages/references"), path.join(dir, "references"), {
				recursive: true,
			});
			const scope = path.join(dir, "references/node_modules/@shop");
			mkdirSync(scope, { recursive: true });
			symlinkSync(path.join(dir, "references/kit"), path.join(scope, "kit"), "dir");
		}, 180_000);

		it.each(compilers)("T-23: right and wrong use, each list of adapters, and without strict, with %s", {
			timeout: 180_000,
		}, async (compiler) => {
			for (const [index, files] of [TYPE_TESTS, ...Object.values(REGISTRIES), NOT_STRICT].entries()) {
				const project = `tsconfig.${compiler}-${index}.json`;
				writeFileSync(path.join(dir, project), tsconfigOf(files, files !== NOT_STRICT));
				await runIn(dir, `../${compiler}/bin/tsc`, "--noEmit", "--project", project);
			}
		});

		it("T-23: the builders are classes for Node, which only removes the types", { timeout: 60_000 }, async () => {
			cpSync(path.join(ROOT_DIR, "tests/fixtures/packages/builders.ts"), path.join(dir, "stripped.mts"));
			await expectBuilders(dir, "stripped.mts");
		});

		it.each(compilers)("T-23: the builders are classes with verbatimModuleSyntax, with %s", {
			timeout: 60_000,
		}, async (compiler) => {
			const name = `verbatim-${compiler}`;
			cpSync(path.join(ROOT_DIR, "tests/fixtures/packages/builders.ts"), path.join(dir, `${name}.mts`));
			const { compilerOptions } = JSON.parse(tsconfigOf([]));
			writeFileSync(
				path.join(dir, `tsconfig.${name}.json`),
				JSON.stringify({ compilerOptions: { ...compilerOptions, verbatimModuleSyntax: true }, files: [`${name}.mts`] })
			);
			await runIn(dir, `../${compiler}/bin/tsc`, "--project", `tsconfig.${name}.json`);
			await expectBuilders(dir, `${name}.mjs`);
		});

		it.each(compilers)("T-23: projects with references, with %s", { timeout: 180_000 }, async (compiler) => {
			await runIn(path.join(dir, "references"), `../${compiler}/bin/tsc`, "--build", "--force");
		});
	});

	it.each(["module", "commonjs"] as const)("T-PKG-11: the command works in a project of type %s with TypeScript 7", {
		timeout: 180_000,
	}, async (type) => {
		const dir = path.join(WORK_DIR, `typescript-7-${type}`);
		const dependencies = {
			typescript: "7.1.2",
			testurio: `file:${archiveOf("packages/core")}`,
			"@testurio/cli": `file:${archiveOf("packages/cli")}`,
		};
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ts7", private: true, type, dependencies }));
		await runIn(dir, "pnpm", "install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline");
		cpSync(path.join(ROOT_DIR, "tests/fixtures/petstore.yaml"), path.join(dir, "api/openapi.yaml"));
		cpSync(path.join(ROOT_DIR, "tests/fixtures/chat-service.proto"), path.join(dir, "proto/service.proto"));

		// The inputs are those of the config that init creates
		await runIn(dir, "pnpm", "exec", "testurio", "init");
		await runIn(dir, "pnpm", "exec", "testurio", "generate");
		expect(readFileSync(path.join(dir, "api/openapi.schema.ts"), "utf-8")).toContain("z.object(");
		expect(readFileSync(path.join(dir, "proto/service.schema.ts"), "utf-8")).toContain("z.object(");

		writeFileSync(path.join(dir, "testurio.config.ts"), "enum A { B }\nexport default { generate: A.B };\n");
		await expect(runIn(dir, "pnpm", "exec", "testurio", "generate")).rejects.toThrow("install TypeScript 5 or 6");
	});

	it.each(["4.1.0", "5.1.1", "99.0.0"])("T-38: names the supported versions when it finds Vitest %s", {
		timeout: 180_000,
	}, async (version) => {
		const dir = path.join(WORK_DIR, `vitest-${version}`);
		const isReal = version !== "99.0.0";
		mkdirSync(path.join(dir, "next"), { recursive: true });
		// A version that nobody knows, without the exports of today
		const next = {
			name: "vitest",
			version,
			type: "module",
			exports: { ".": "./index.js", "./package.json": "./package.json" },
		};
		writeFileSync(path.join(dir, "next/package.json"), JSON.stringify(next));
		writeFileSync(path.join(dir, "next/index.js"), "export const it = () => {};\n");
		const dependencies = {
			testurio: `file:${archiveOf("packages/core")}`,
			"@testurio/vitest": `file:${archiveOf("packages/vitest")}`,
			vitest: isReal ? version : "file:./next",
		};
		writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "old", private: true, dependencies }));
		await runIn(dir, "pnpm", "install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline");
		// Otherwise Vitest takes the cache of this repository, sees another lockfile and deletes it under the running tests
		const config = { test: { fsModuleCachePath: path.join(dir, "node_modules/.vitest-cache") } };
		writeFileSync(path.join(dir, "vitest.config.mjs"), `export default ${JSON.stringify(config)};\n`);
		const load = () => run(process.execPath, ["--input-type=module", "-e", 'import "@testurio/vitest"'], { cwd: dir });
		const output = isReal ? await runTests(dir) : await load().catch(({ stderr }) => String(stderr));

		expect(output).toContain(`@testurio/vitest needs Vitest 5.1.2 or later of version 5, found ${version}.`);
		expect(output).toContain("Fix: install vitest@5");
	});

	it("T-PKG-02: a package without its dist fails", { timeout: 180_000 }, async () => {
		const broken = path.join(WORK_DIR, "broken-core");
		mkdirSync(broken, { recursive: true });
		writeFileSync(path.join(broken, "package.json"), JSON.stringify({ ...manifestOf("packages/core"), files: [] }));
		await runIn(broken, "pnpm", "--ignore-workspace", "pack", "--out", "broken.tgz");

		const archives = folders.map((folder) =>
			folder === "packages/core" ? path.join(broken, "broken.tgz") : archiveOf(folder)
		);
		const dir = await createProject("without-dist", "module", archives);
		await expect(runIn(dir, "tsc")).rejects.toThrow("Cannot find module 'testurio'");
		await expect(runSmoke(dir)).rejects.toThrow("ERR_MODULE_NOT_FOUND");
		await expect(runIn(ROOT_DIR, "publint", "run", archives[folders.indexOf("packages/core")])).rejects.toThrow(
			"does not exist"
		);
	});

	it("T-PKG-04: the build has no helpers for async functions and class fields", () => {
		const files = globSync("packages/*/dist/*.{js,mjs}", { cwd: ROOT_DIR });
		expect(new Set(files.map((file) => file.split(path.sep)[1])).size).toBe(folders.length);
		const compiledDown = files.filter((file) =>
			/\b__(?:async|awaiter|generator|publicField)\b/.test(readFileSync(path.join(ROOT_DIR, file), "utf-8"))
		);
		expect(compiledDown).toEqual([]);
	});
});

describe("Release script", () => {
	/** Never the current version, so that there is always something to change */
	const VERSION = "100.0.0";
	const copy = path.join(WORK_DIR, "release");
	const files = ["package.json", ...folders.map((folder) => path.join(folder, "package.json"))];
	const texts = () => files.map((file) => readFileSync(path.join(copy, file), "utf-8"));
	const release = (...args: string[]) =>
		run(process.execPath, [path.join(ROOT_DIR, "scripts/release.mjs"), ...args], { cwd: copy });

	beforeAll(() => {
		for (const file of [...files, "pnpm-workspace.yaml", "pnpm-lock.yaml", "README.md", "packages/core/README.md"]) {
			cpSync(path.join(ROOT_DIR, file), path.join(copy, file));
		}
	});

	it("T-PKG-05: a dry run lists all packages and changes nothing", async () => {
		const before = texts();
		const { stdout } = await release(VERSION, "--dry-run");

		for (const { name, version } of folders.map((folder) => manifestOf(folder))) {
			expect(stdout).toContain(`\n${name}: ${version} → ${VERSION}\n`);
		}
		expect(texts()).toEqual(before);
	});

	it("T-PKG-05: sets the version everywhere, and a second run changes nothing", { timeout: 180_000 }, async () => {
		writeFileSync(path.join(copy, "README.md"), "# New text\n");
		await release(VERSION);

		const after = texts();
		expect(after.map((text) => JSON.parse(text).version)).toEqual(files.map(() => VERSION));
		expect(readFileSync(path.join(copy, "packages/core/README.md"), "utf-8")).toBe("# New text\n");
		await release(VERSION);
		expect(texts()).toEqual(after);

		// pnpm replaces the peer range when it packs
		await runIn(copy, "pnpm", "install", "--prefer-offline", "--no-frozen-lockfile", "--ignore-scripts");
		const others = folders.filter((folder) => folder !== "packages/core");
		for (const folder of others) {
			await runIn(path.join(copy, folder), "pnpm", "pack", "--out", "packed.tgz");
			await run("tar", ["xzf", "packed.tgz"], { cwd: path.join(copy, folder) });
			expect(manifestOf(path.join(folder, "package"), copy)).toMatchObject({
				version: VERSION,
				peerDependencies: { testurio: `^${VERSION}` },
			});
		}
	});

	it.each([
		[[]],
		[["minor"]],
		[["0.9"]],
		[["0.9.0", "0.9.1"]],
		[["0.9.0", "--publish"]],
	])("T-PKG-05: refuses the arguments %j", async (args) => {
		const before = texts();
		await expect(release(...args)).rejects.toThrow();
		expect(texts()).toEqual(before);
	});
});
