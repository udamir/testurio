/**
 * What the packages export, checked with the TypeScript compiler.
 *
 * A name in public-exports.json is a promise until the next major version. After an intended change run
 * `UPDATE_EXPORTS=1 pnpm vitest run tests/types/public-api.test.ts` and look at the diff.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { isExportDeclaration, isExportSpecifier, isStringLiteral } from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API, flattenDiagnosticMessage, type Program, SymbolFlags, type Symbol as TsSymbol } from "typescript/sync";
import { afterAll, describe, expect, it } from "vitest";
import { checkBuilt } from "../helpers/run-vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PACKAGES = path.join(ROOT, "packages");
const LIST = path.join(import.meta.dirname, "public-exports.json");

type Exports = Record<string, { values: string[]; types: string[] }>;

const folders = readdirSync(PACKAGES);
const nameOf = (folder: string) => (folder === "core" ? "testurio" : `@testurio/${folder}`);
const entryOf = (folder: string) => path.join(PACKAGES, folder, "src/index.ts");
/** By the name for an import. testurio/internal is not public. */
const entries: Record<string, string> = {
	...Object.fromEntries(folders.map((folder) => [nameOf(folder), entryOf(folder)])),
	"@testurio/vitest/reporter": path.join(PACKAGES, "vitest/src/reporter.ts"),
};

const api = new API();
afterAll(() => api.close());
const { options } = api.parseConfigFile(path.join(ROOT, "tsconfig.json"));

/** All files below a folder, as [path from the root, text] */
function filesOf(folder: string, extension: string): Array<[string, string]> {
	return readdirSync(folder, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(extension))
		.map((entry) => path.join(entry.parentPath, entry.name))
		.filter((file) => !file.includes("node_modules"))
		.map((file) => [path.relative(ROOT, file), readFileSync(file, "utf8")]);
}

function exportsOf(program: Program, entry: string): Exports[string] {
	const { checker } = program.getProject();
	const file = program.getSourceFile(entry);
	const module = file && checker.getSymbolAtLocation(file);
	const names: Exports[string] = { values: [], types: [] };
	for (const symbol of module ? checker.getExportsOfModule(module) : []) {
		const isAlias = (symbol.flags & SymbolFlags.Alias) !== 0;
		const target = isAlias ? checker.getAliasedSymbol(symbol) : symbol;
		const isValue = (target.flags & SymbolFlags.Value) !== 0 && !isTypeOnly(symbol);
		names[isValue ? "values" : "types"].push(symbol.name);
	}
	names.values.sort();
	names.types.sort();
	return names;
}

/** `export type { Class }` gives the type of a class, but not the class */
function isTypeOnly(symbol: TsSymbol): boolean {
	return symbol.declarations.some((handle) => {
		const declaration = handle.resolve();
		if (!declaration || !isExportSpecifier(declaration)) return false;
		const list = declaration.parent.parent;
		return declaration.isTypeOnly || (isExportDeclaration(list) && list.isTypeOnly);
	});
}

/** Names of the modules that a file imports or exports from */
function importsOf(text: string): string[] {
	const { sourceFile } = api.createSourceFile("file.ts", text);
	return sourceFile.imports.filter(isStringLiteral).map((name) => name.text);
}

/** Declaration files that a user of a package gets, starting at its entry */
function declarationsOf(program: Program, entry: string): Map<string, string> {
	const found = new Map<string, string>();
	const open = [entry];
	const resolver = api.createModuleResolver(options);
	for (let file = open.pop(); file !== undefined; file = open.pop()) {
		if (found.has(file)) continue;
		const [output] = program.getDeclarationEmit([file]).outputFiles.values();
		found.set(file, output.text);
		for (const fileName of importsOf(output.text)) {
			if (!fileName.startsWith(".")) continue;
			const { resolvedModule } = resolver.resolveModuleName(fileName, path.dirname(file));
			if (resolvedModule) open.push(resolvedModule.resolvedFileName);
		}
	}
	return found;
}

describe("exports", () => {
	const program = api.createProgram(Object.values(entries), {
		...options,
		noEmit: false,
		allowImportingTsExtensions: false,
		declaration: true,
		emitDeclarationOnly: true,
	});

	it("T-TYP-04: every package exports the names of the list, and nothing else", () => {
		const actual: Exports = Object.fromEntries(
			Object.entries(entries).map(([name, entry]) => [name, exportsOf(program, entry)])
		);
		if (process.env.UPDATE_EXPORTS) writeFileSync(LIST, `${JSON.stringify(actual, null, "\t")}\n`);
		expect(actual).toEqual(JSON.parse(readFileSync(LIST, "utf8")));
	});

	it.each([
		["adapter-kafka", "kafkajs"],
		["cli", "orval"],
	])("T-TYP-08: the declarations of %s do not need %s", (folder, library) => {
		const declarations = declarationsOf(program, entryOf(folder));
		expect(declarations.size).toBeGreaterThan(2);
		for (const [file, text] of declarations) expect(text, file).not.toMatch(new RegExp(`["']${library}["']`));
	});

	it("T-TYP-08: the CLI keeps how it recognises a specification to itself", () => {
		const { values } = exportsOf(program, entryOf("cli"));
		expect(values).toContain("defineConfig");
		expect(values).not.toContain("OPENAPI_EXTENSIONS");
		expect(values).not.toContain("detectSourceType");
	});
});

describe("sources", () => {
	const sources = folders.flatMap((folder) => filesOf(path.join(PACKAGES, folder, "src"), ".ts"));

	it("T-TYP-05: packages import each other only by the names testurio, testurio/internal and testurio/extend", () => {
		const imports = sources.flatMap(([file, text]) => importsOf(text).map((fileName) => ({ file, fileName })));
		const wrong = imports.filter(({ file, fileName }) => {
			// `testurio run` loads it on demand
			if (file.endsWith(path.normalize("cli/src/run/command.ts")) && fileName === "@testurio/vitest/run") return false;
			if (!fileName.startsWith("."))
				return /testurio/.test(fileName) && !/^testurio(\/(internal|extend))?$/.test(fileName);
			const target = path.join(path.dirname(file), fileName);
			return (
				target !== path.join(packageOf(file), "package.json") &&
				!target.startsWith(path.join(packageOf(file), "src", path.sep))
			);
		});
		expect(imports.length).toBeGreaterThan(300);
		expect(wrong).toEqual([]);
	});

	it("T-TYP-07: nothing is left of the recorder", () => {
		const recorder = /getRecorder|\brecorder\b|recording: true|\.interactions\b|InteractionRecorder/;
		const docs = filesOf(path.join(ROOT, "docs-site"), ".md").filter(([file]) => !/changelog|migration/.test(file));
		const found = [...sources, ...docs].filter(([, text]) => recorder.test(text));
		expect(found.map(([file]) => file)).toEqual([]);
	});
});

/** "packages/core" for a file of it */
function packageOf(file: string): string {
	return file.split(path.sep).slice(0, 2).join(path.sep);
}

describe("built declarations of testurio", () => {
	const require = createRequire(import.meta.url);

	it.each([
		["index.d.mts", "index.mjs"],
		["index.d.ts", "index.js"],
		["internal.d.mts", "internal.mjs"],
		["internal.d.ts", "internal.js"],
	])("T-18: every value that %s names is in %s", (declarations, code) => {
		checkBuilt(["core"]);
		const file = path.join(PACKAGES, "core/dist", declarations);
		const built = api.createProgram([file], { ...options, paths: undefined });
		const { values } = exportsOf(built, file);
		const real: object = require(path.join(PACKAGES, "core/dist", code));

		expect(values.length).toBeGreaterThan(30);
		expect(values.filter((name) => !(name in real))).toEqual([]);
	});
});

describe("types of testurio in the code of a user", () => {
	const compile = (name: string) => {
		const file = path.join(import.meta.dirname, name);
		return errorsOf(new Map([[file, readFileSync(file, "utf8")]]));
	};

	it("T-18: the exported builders are the classes of the steps", () => {
		expect(compile("step-builders.ts")).toEqual([]);
	});

	it("T-18: codes of modules are codes, a mistyped built-in one is refused, and tables follow § Migration", () => {
		expect(compile("module-codes.ts")).toEqual([]);
	});
});

describe("examples in the package comments", () => {
	it.each(Object.entries(entries))("T-TYP-06: that of %s compiles", (name, entry) => {
		const [comment = ""] = readFileSync(entry, "utf8").match(/^\/\*\*[\s\S]*?\*\//) ?? [];
		const text = comment.replace(/^ \* ?/gm, "");
		const examples = [...text.matchAll(/```typescript\n([\s\S]*?)```/g)].map((match, index) => {
			const file = path.join(ROOT, `tests/types/example-${name.replaceAll("/", "-")}-${index}.ts`);
			return [file, match[1]] as const;
		});
		if (name === "testurio") expect(examples).toHaveLength(1);
		expect(errorsOf(new Map(examples))).toEqual([]);
	});
});

/** Compile files that exist only here */
function errorsOf(files: Map<string, string>): string[] {
	const rootFiles = [...files.keys()];
	const compilerOptions = { ...options, noUnusedLocals: false, noUnusedParameters: false };
	const { operation } = api.createSnapshot({
		createPrograms: [{ rootFiles, compilerOptions }],
		fileSystem: createFileSystemLayer([...files]),
	});
	const [program] = operation.createdPrograms;
	const found = [...program.getSyntacticDiagnostics(rootFiles), ...program.getSemanticDiagnostics(rootFiles)];
	return found.map((diagnostic) => flattenDiagnosticMessage(diagnostic, "\n"));
}
