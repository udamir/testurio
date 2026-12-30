/**
 * TypeScript blocks of the documentation as modules.
 *
 * A page is read from top to bottom: a block may use every name that an earlier block of its page
 * declares or imports. Code in a comment `<!-- snippet ... -->` counts as a block that readers do not
 * see. A block marked `ts fragment` is no program and is skipped.
 */

import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import * as is from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API, flattenDiagnosticMessage } from "typescript/sync";

export const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
/** Modules that the documentation imports and that do not exist here, for example generated files */
const SUPPORT_DIR = path.join(import.meta.dirname, "modules");

/** The process of the compiler ends together with this one */
const api = new API();

/** The pages of testurio/extend: a block that begins with `// name.ts` is a file, and the others import it */
export const KIT_PAGES = [
	"docs-site/advanced/extend.md",
	"docs-site/examples/udp-server.md",
	"docs-site/examples/rest-api.md",
];
/** The name that the first line of a block gives it */
export const FILE_NAME = /^\/\/ ([\w.-]+\.ts)\n/;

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
	/** By the name that the first line of a block gives it: the module of the block */
	const files = new Map<string, string>();
	const prefix = page.replace(/\.md$/, "").replaceAll(/[^\w]+/g, "_");
	return blocks
		.filter((block) => !block.fragment)
		.map((block) => {
			const name = `${prefix}_${block.line}`;
			const code = KIT_PAGES.includes(page)
				? block.code.replaceAll(/(from ['"]\.\/)([\w.-]+)(?=['"])/g, (all, from, file) =>
						files.has(file) ? `${from}${files.get(file)}.ts` : all
					)
				: block.code;
			const printed = FILE_NAME.exec(block.code)?.[1];
			// With its extension, because Node finds it only by that
			if (printed) files.set(printed, name);
			const { used, declared, exported, types } = namesOf(code);
			const imports = [...used]
				.filter((used) => !declared.has(used) && declaredIn.has(used))
				.map((used) => `import { ${used} } from "./${declaredIn.get(used)}";`);
			for (const own of declared) declaredIn.set(own, name);
			const open = [...declared].filter((own) => !exported.has(own));
			const values = open.filter((own) => !types.has(own));
			const footer = `export { ${values.join(", ")} };\nexport type { ${open.filter((own) => types.has(own)).join(", ")} };`;
			return { ...block, name, source: [...imports, code, footer].join("\n"), offset: imports.length };
		});
}

function namesOf(code: string) {
	const file = api.createSourceFile("block.ts", code).sourceFile;
	const used = new Set<string>();
	const declared = new Set<string>();
	const exported = new Set<string>();
	const types = new Set<string>();

	const visit = (node: ts.Node): void => {
		if (is.isIdentifier(node)) used.add(node.text);
		node.forEachChild(visit);
	};
	visit(file);

	const addBinding = (name: ts.BindingName, names: Set<string>): void => {
		if (is.isIdentifier(name)) names.add(name.text);
		else for (const element of name.elements) if (element.name) addBinding(element.name, names);
	};
	for (const statement of file.statements) {
		if (is.isVariableStatement(statement)) {
			for (const { name } of statement.declarationList.declarations) {
				addBinding(name, declared);
				if (statement.modifiers?.some(isExport)) addBinding(name, exported);
			}
		} else if (is.isImportDeclaration(statement)) {
			const { importClause: clause } = statement;
			const names = clause?.namedBindings;
			const locals = names && is.isNamedImports(names) ? names.elements.map((element) => element) : [];
			for (const { name, isTypeOnly } of locals) {
				declared.add(name.text);
				if (isTypeOnly || clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) types.add(name.text);
			}
			if (names && is.isNamespaceImport(names)) declared.add(names.name.text);
			if (clause?.name) declared.add(clause.name.text);
		} else if (isNamedDeclaration(statement) && statement.name) {
			declared.add(statement.name.text);
			if (is.isInterfaceDeclaration(statement) || is.isTypeAliasDeclaration(statement)) types.add(statement.name.text);
			if (is.canHaveModifiers(statement) && statement.modifiers?.some(isExport)) exported.add(statement.name.text);
		}
	}
	return { used, declared, exported, types };
}

const isExport = (modifier: ts.ModifierLike) => modifier.kind === ts.SyntaxKind.ExportKeyword;

function isNamedDeclaration(node: ts.Statement) {
	return (
		is.isFunctionDeclaration(node) ||
		is.isClassDeclaration(node) ||
		is.isInterfaceDeclaration(node) ||
		is.isTypeAliasDeclaration(node)
	);
}

/** Compile the modules against the packages. Returns `page:line: error` for each error. */
export function compile(modules: SnippetModule[]): string[] {
	const configFile = path.join(ROOT_DIR, "tsconfig.json");
	const { options } = api.parseConfigFile(configFile);
	Object.assign(options, { noUnusedLocals: false, noUnusedParameters: false, noImplicitReturns: false });
	const virtual = new Map(modules.map((module) => [path.join(import.meta.dirname, `${module.name}.ts`), module]));

	const packages = globSync("packages/*", { cwd: ROOT_DIR }).map((folder) => path.join(ROOT_DIR, folder));
	const standard = api.createModuleResolver(options);
	const moduleResolver = api.createModuleResolver(options, {
		resolveModuleName: (text, directory, mode, { snapshot }) => {
			// The packages bring what an example of them needs, such as @grpc/grpc-js
			const origins = directory === import.meta.dirname ? [directory, ...packages] : [directory];
			for (const origin of origins) {
				const { resolvedModule } = standard.resolveModuleName(text, origin, mode, { snapshot });
				if (resolvedModule) return resolvedModule;
			}
			const support = path.join(SUPPORT_DIR, `${path.basename(text)}.ts`);
			return directory === import.meta.dirname && existsSync(support) ? { resolvedFileName: support } : undefined;
		},
	});

	const { operation } = api.createSnapshot({
		createPrograms: [{ rootFiles: [...virtual.keys()], compilerOptions: options, options: { moduleResolver } }],
		fileSystem: createFileSystemLayer([...virtual].map(([file, { source }]) => [file, source])),
	});
	const [program] = operation.createdPrograms;
	return [...virtual].flatMap(([file, module]) =>
		[...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map((diagnostic) => {
			const line = module.source.slice(0, diagnostic.pos).split("\n").length - module.offset + module.line - 1;
			return `${module.page}:${line}: ${flattenDiagnosticMessage(diagnostic, "\n").split("\n").slice(0, 4).join(" | ")}`;
		})
	);
}
