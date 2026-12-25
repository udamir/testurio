/**
 * TypeScript blocks of the documentation as modules.
 *
 * A page is read from top to bottom: a block may use every name that an earlier block of its page
 * declares or imports. Code in a comment `<!-- snippet ... -->` counts as a block that readers do not
 * see. A block marked `ts fragment` is no program and is skipped.
 */

import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
/** Modules that the documentation imports and that do not exist here, for example generated files */
const SUPPORT_DIR = path.join(import.meta.dirname, "modules");

export interface Block {
	/** Path of the page below the project */
	page: string;
	/** Line of the first line of code */
	line: number;
	code: string;
	fragment: boolean;
	/** From a comment of the page */
	hidden: boolean;
}

export interface SnippetModule extends Block {
	/** File name without extension, unique in all pages */
	name: string;
	/** Code with the imports from earlier blocks and the exports for later ones */
	source: string;
	/** Lines of `source` before the code of the block */
	offset: number;
}

/** Pages of the documentation and README files, relative to the project */
export function documentationPages(): string[] {
	const exclude = (name: string) => name.includes("node_modules");
	return globSync(["docs-site/**/*.md", "README.md", "packages/*/README.md"], { cwd: ROOT_DIR, exclude }).sort();
}

export function readPage(page: string): string {
	return readFileSync(path.join(ROOT_DIR, page), "utf8");
}

export function blocksOf(page: string, text = readPage(page)): Block[] {
	const pattern = /^```(?:ts|typescript)\b([^\n]*)\n(.*?)^```[ \t]*$|^<!-- snippet\n(.*?)^-->$/gms;
	return [...text.matchAll(pattern)].map((match) => {
		const hidden = match[3] !== undefined;
		return {
			page,
			line: text.slice(0, match.index).split("\n").length + 1,
			code: hidden ? match[3] : match[2],
			fragment: !hidden && /\bfragment\b/.test(match[1]),
			hidden,
		};
	});
}

/** The blocks of a page that are programs, each with the names of the earlier ones */
export function modulesOf(page: string, blocks = blocksOf(page)): SnippetModule[] {
	const declaredIn = new Map<string, string>();
	const prefix = page.replace(/\.md$/, "").replaceAll(/[^\w]+/g, "_");
	return blocks
		.filter((block) => !block.fragment)
		.map((block) => {
			const name = `${prefix}_${block.line}`;
			const { used, declared, exported, types } = namesOf(block.code);
			const imports = [...used]
				.filter((used) => !declared.has(used) && declaredIn.has(used))
				.map((used) => `import { ${used} } from "./${declaredIn.get(used)}";`);
			for (const own of declared) declaredIn.set(own, name);
			const open = [...declared].filter((own) => !exported.has(own));
			const values = open.filter((own) => !types.has(own));
			const footer = `export { ${values.join(", ")} };\nexport type { ${open.filter((own) => types.has(own)).join(", ")} };`;
			return { ...block, name, source: [...imports, block.code, footer].join("\n"), offset: imports.length };
		});
}

function namesOf(code: string) {
	const file = ts.createSourceFile("block.ts", code, ts.ScriptTarget.ESNext, true);
	const used = new Set<string>();
	const declared = new Set<string>();
	const exported = new Set<string>();
	const types = new Set<string>();

	const visit = (node: ts.Node): void => {
		if (ts.isIdentifier(node)) used.add(node.text);
		ts.forEachChild(node, visit);
	};
	visit(file);

	const addBinding = (name: ts.BindingName, names: Set<string>): void => {
		if (ts.isIdentifier(name)) names.add(name.text);
		else for (const element of name.elements) if (ts.isBindingElement(element)) addBinding(element.name, names);
	};
	for (const statement of file.statements) {
		if (ts.isVariableStatement(statement)) {
			for (const { name } of statement.declarationList.declarations) {
				addBinding(name, declared);
				if (statement.modifiers?.some(isExport)) addBinding(name, exported);
			}
		} else if (ts.isImportDeclaration(statement)) {
			const { importClause: clause } = statement;
			const names = clause?.namedBindings;
			const locals = names && ts.isNamedImports(names) ? names.elements.map((element) => element) : [];
			for (const { name, isTypeOnly } of locals) {
				declared.add(name.text);
				if (isTypeOnly || clause?.isTypeOnly) types.add(name.text);
			}
			if (names && ts.isNamespaceImport(names)) declared.add(names.name.text);
			if (clause?.name) declared.add(clause.name.text);
		} else if (isNamedDeclaration(statement) && statement.name) {
			declared.add(statement.name.text);
			if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) types.add(statement.name.text);
			if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(isExport))
				exported.add(statement.name.text);
		}
	}
	return { used, declared, exported, types };
}

const isExport = (modifier: ts.ModifierLike) => modifier.kind === ts.SyntaxKind.ExportKeyword;

function isNamedDeclaration(node: ts.Statement) {
	return (
		ts.isFunctionDeclaration(node) ||
		ts.isClassDeclaration(node) ||
		ts.isInterfaceDeclaration(node) ||
		ts.isTypeAliasDeclaration(node)
	);
}

/** Compile the modules against the packages. Returns `page:line: error` for each error. */
export function compile(modules: SnippetModule[]): string[] {
	const configFile = path.join(ROOT_DIR, "tsconfig.json");
	const { options } = ts.parseJsonConfigFileContent(
		ts.readConfigFile(configFile, ts.sys.readFile).config,
		ts.sys,
		ROOT_DIR
	);
	Object.assign(options, { noUnusedLocals: false, noUnusedParameters: false, noImplicitReturns: false });
	const virtual = new Map(modules.map((module) => [path.join(import.meta.dirname, `${module.name}.ts`), module]));

	const host = ts.createCompilerHost(options);
	const { fileExists, readFile, getSourceFile } = host;
	host.fileExists = (file) => virtual.has(file) || fileExists(file);
	host.readFile = (file) => virtual.get(file)?.source ?? readFile(file);
	host.getSourceFile = (file, target, ...rest) => {
		const module = virtual.get(file);
		return module ? ts.createSourceFile(file, module.source, target) : getSourceFile(file, target, ...rest);
	};
	const packages = globSync("packages/*/package.json", { cwd: ROOT_DIR }).map((file) => path.join(ROOT_DIR, file));
	host.resolveModuleNameLiterals = (literals, containingFile) =>
		literals.map(({ text }) => {
			// The packages bring what an example of them needs, such as @grpc/grpc-js
			const origins = virtual.has(containingFile) ? [containingFile, ...packages] : [containingFile];
			for (const origin of origins) {
				const result = ts.resolveModuleName(text, origin, options, host);
				if (result.resolvedModule) return result;
			}
			const support = path.join(SUPPORT_DIR, `${path.basename(text)}.ts`);
			if (!virtual.has(containingFile) || !existsSync(support)) return { resolvedModule: undefined };
			return { resolvedModule: { resolvedFileName: support, extension: ts.Extension.Ts } };
		});

	const program = ts.createProgram([...virtual.keys()], options, host);
	return [...virtual].flatMap(([file, module]) => {
		const sourceFile = program.getSourceFile(file);
		return [...program.getSyntacticDiagnostics(sourceFile), ...program.getSemanticDiagnostics(sourceFile)].map(
			({ start = 0, messageText }) => {
				const line = module.source.slice(0, start).split("\n").length - module.offset + module.line - 1;
				return `${module.page}:${line}: ${ts.flattenDiagnosticMessageText(messageText, "\n").split("\n").slice(0, 4).join(" | ")}`;
			}
		);
	});
}
