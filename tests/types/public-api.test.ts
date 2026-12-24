/**
 * What the packages export, checked with the TypeScript compiler.
 *
 * A name in public-exports.json is a promise until the next major version. After an intended change run
 * `UPDATE_EXPORTS=1 pnpm vitest run tests/types/public-api.test.ts` and look at the diff.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PACKAGES = path.join(ROOT, "packages");
const LIST = path.join(import.meta.dirname, "public-exports.json");

type Exports = Record<string, { values: string[]; types: string[] }>;

const folders = readdirSync(PACKAGES);
const nameOf = (folder: string) => (folder === "core" ? "testurio" : `@testurio/${folder}`);
const entryOf = (folder: string) => path.join(PACKAGES, folder, "src/index.ts");

const { config } = ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile);
const { options } = ts.parseJsonConfigFileContent({ ...config, files: [], include: [] }, ts.sys, ROOT);

/** All files below a folder, as [path from the root, text] */
function filesOf(folder: string, extension: string): Array<[string, string]> {
	return readdirSync(folder, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(extension))
		.map((entry) => path.join(entry.parentPath, entry.name))
		.filter((file) => !file.includes("node_modules"))
		.map((file) => [path.relative(ROOT, file), readFileSync(file, "utf8")]);
}

function exportsOf(program: ts.Program, entry: string): Exports[string] {
	const checker = program.getTypeChecker();
	const file = program.getSourceFile(entry);
	const module = file && checker.getSymbolAtLocation(file);
	const names: Exports[string] = { values: [], types: [] };
	for (const symbol of module ? checker.getExportsOfModule(module) : []) {
		const isAlias = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
		const target = isAlias ? checker.getAliasedSymbol(symbol) : symbol;
		const isValue = (target.flags & ts.SymbolFlags.Value) !== 0 && !isTypeOnly(symbol);
		names[isValue ? "values" : "types"].push(symbol.name);
	}
	names.values.sort();
	names.types.sort();
	return names;
}

/** `export type { Class }` gives the type of a class, but not the class */
function isTypeOnly(symbol: ts.Symbol): boolean {
	return (symbol.declarations ?? []).some(
		(declaration) =>
			ts.isExportSpecifier(declaration) && (declaration.isTypeOnly || declaration.parent.parent.isTypeOnly)
	);
}

/** Declaration files that a user of a package gets, starting at its entry */
function declarationsOf(program: ts.Program, entry: string): Map<string, string> {
	const found = new Map<string, string>();
	const open = [entry];
	for (let file = open.pop(); file !== undefined; file = open.pop()) {
		if (found.has(file)) continue;
		let text = "";
		program.emit(program.getSourceFile(file), (_name, content) => (text = content), undefined, true);
		found.set(file, text);
		for (const { fileName } of ts.preProcessFile(text).importedFiles) {
			if (!fileName.startsWith(".")) continue;
			const { resolvedModule } = ts.resolveModuleName(fileName, file, options, ts.sys);
			if (resolvedModule) open.push(resolvedModule.resolvedFileName);
		}
	}
	return found;
}

describe("exports", () => {
	const program = ts.createProgram(folders.map(entryOf), {
		...options,
		noEmit: false,
		allowImportingTsExtensions: false,
		declaration: true,
		emitDeclarationOnly: true,
	});

	it("T-TYP-04: every package exports the names of the list, and nothing else", () => {
		const actual: Exports = Object.fromEntries(
			folders.map((folder) => [nameOf(folder), exportsOf(program, entryOf(folder))])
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

	it("T-TYP-05: packages import each other only by the names testurio and testurio/internal", () => {
		const imports = sources.flatMap(([file, text]) =>
			ts.preProcessFile(text).importedFiles.map(({ fileName }) => ({ file, fileName }))
		);
		const wrong = imports.filter(({ file, fileName }) => {
			if (!fileName.startsWith(".")) return /testurio/.test(fileName) && !/^testurio(\/internal)?$/.test(fileName);
			const target = path.join(path.dirname(file), fileName);
			return target !== path.join(packageOf(file), "package.json") && !target.startsWith(`${packageOf(file)}/src/`);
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

describe("examples in the package comments", () => {
	it.each(folders)("T-TYP-06: that of %s compiles", (folder) => {
		const [comment = ""] = readFileSync(entryOf(folder), "utf8").match(/^\/\*\*[\s\S]*?\*\//) ?? [];
		const text = comment.replace(/^ \* ?/gm, "");
		const examples = [...text.matchAll(/```typescript\n([\s\S]*?)```/g)].map((match, index) => {
			const file = path.join(ROOT, `tests/types/example-${folder}-${index}.ts`);
			return [file, match[1]] as const;
		});
		if (folder === "core") expect(examples).toHaveLength(1);
		expect(errorsOf(new Map(examples))).toEqual([]);
	});
});

/** Compile files that exist only here */
function errorsOf(files: Map<string, string>): string[] {
	const strict = { ...options, noUnusedLocals: false, noUnusedParameters: false };
	const host = ts.createCompilerHost(strict);
	const { fileExists, readFile, getSourceFile } = host;
	host.fileExists = (file) => files.has(file) || fileExists(file);
	host.readFile = (file) => files.get(file) ?? readFile(file);
	host.getSourceFile = (file, target, ...rest) => {
		const text = files.get(file);
		return text === undefined ? getSourceFile(file, target, ...rest) : ts.createSourceFile(file, text, target);
	};
	const program = ts.createProgram([...files.keys()], strict, host);
	return [...files.keys()].flatMap((name) => {
		const file = program.getSourceFile(name);
		const found = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
		return found.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));
	});
}
