/**
 * Whether the test files of a run share one process, as components with `lifetime: "run"` need it.
 */

import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isObject } from "testurio/internal";
import { parseAst, type TestProject, type TestSpecification } from "vitest/node";

/** Of these the modules stay loaded from file to file */
const KEEPING_POOLS = ["forks", "threads"];

/** They run no code of a test file in a process of Vitest */
const FOREIGN_POOLS = ["typescript", "browser"];

/**
 * The project whose files all run in one process, or undefined. Every project counts when it has the only file of the
 * run. Not two at the same time: they would be two processes with the same components.
 */
export async function oneProcessProject(
	specifications: readonly TestSpecification[]
): Promise<TestProject | undefined> {
	const files = specifications.filter(({ pool }) => !FOREIGN_POOLS.includes(pool));
	if (files.length === 1) return files[0].project;
	const shared = new Set(files.map(({ project }) => project).filter(keepsProcess));
	if (shared.size !== 1) return undefined;
	const [project] = shared;
	const own = files.filter((file) => file.project === project);
	if (own.some(({ pool }) => !KEEPING_POOLS.includes(pool))) return undefined;
	const environments = await Promise.all(own.map(environmentOf));
	return new Set(environments).size === 1 ? project : undefined;
}

function keepsProcess({ config }: TestProject): boolean {
	return !config.isolate && config.maxWorkers === 1;
}

/**
 * Name and options of the environment of a file. Vitest starts a new process when they change. It reads them from a
 * comment, by the same two expressions, and does not offer the result.
 */
async function environmentOf({ moduleId, project }: TestSpecification): Promise<string> {
	const code = await readFile(moduleId, "utf8").catch(() => "");
	const name = code.match(/@(?:vitest|jest)-environment\s+([\w-]+)\b/)?.[1] ?? project.config.environment;
	const options = code.match(/@(?:vitest|jest)-environment-options\s+(.+)/)?.[1]?.replace(/\*\/$/, "");
	return `${name} ${sameJson(options)}`;
}

/** Vitest compares the values, not their text */
function sameJson(text = ""): string {
	try {
		return JSON.stringify(JSON.parse(text));
	} catch {
		// Without options, or Vitest refuses the file itself
		return text.trim();
	}
}

// ─── For `testurio run`: which project needs one process ───

/**
 * Switch isolation off for the projects with a component that is kept until the end of the run, where the user has not
 * set it. Otherwise it would start again for each file.
 * In watch mode it stays off for the next runs.
 *
 * @returns The modules with such a component
 */
export async function shareProcesses(
	specifications: readonly TestSpecification[],
	isSetByUser: (project: TestProject) => boolean
): Promise<string[]> {
	const modules: string[] = [];
	// One file is one process
	const byProject = Map.groupBy(specifications.length > 1 ? specifications : [], ({ project }) => project);
	for (const [project, files] of byProject) {
		const { config } = project;
		const canShare =
			config.isolate && config.maxWorkers === 1 && files.some(({ pool }) => KEEPING_POOLS.includes(pool));
		if (!canShare || isSetByUser(project)) continue;
		const module = await findKeptModule(
			project,
			files.map(({ moduleId }) => moduleId)
		);
		if (module === undefined) continue;
		modules.push(module);
		const { sequence } = config;
		config.isolate = false;
		// Vitest refuses projects with different numbers of workers in one group
		const groups = specifications.map((file) => file.project.config.sequence.groupOrder);
		config.sequence = { ...sequence, groupOrder: sequence.groupOrder || Math.max(...groups) + 1 };
	}
	return modules;
}

/** The first module of these files, or of what they import, with `lifetime: "run"` */
async function findKeptModule(project: TestProject, files: readonly string[]): Promise<string | undefined> {
	const { ssr } = project.vite.environments;
	const compile = async (id: string): Promise<Module> => {
		const code = (await ssr.transformRequest(id))?.code;
		const imported = ssr.moduleGraph.getModuleById(id)?.importedModules ?? [];
		return { isKept: code !== undefined && hasKeptComponent(code), imports: [...imported].map((module) => module.id) };
	};
	const read = async (id: string): Promise<Module> => {
		// Other files, and those with import.meta.glob(), import something only when they are compiled
		const text = /\.[cm]?[jt]sx?$/.test(id) ? await readFile(id, "utf8") : undefined;
		if (text === undefined || text.includes("import.meta.glob")) return compile(id);
		if (mayHaveKeptComponent(text)) return { isKept: true, imports: [] };
		const names = new Set([...text.matchAll(IMPORT)].map((match) => match[2]));
		const found = await Promise.all([...names].map((name) => ssr.pluginContainer.resolveId(name, id)));
		return { isKept: false, imports: found.map((module) => module?.id) };
	};
	// Vite needs ten times longer to compile the files than this to read them, and most projects have no such component
	if ((await findModule(files, read)) === undefined) return undefined;
	return findModule(files, compile);
}

interface Module {
	isKept: boolean;
	imports: ReadonlyArray<string | null | undefined>;
}

async function findModule(
	files: readonly string[],
	load: (id: string) => Promise<Module>
): Promise<string | undefined> {
	const seen = new Set<string>();
	// Vitest shows the error of a file that cannot be loaded
	const nothing = (): Module => ({ isKept: false, imports: [] });
	for (let modules = files; modules.length > 0; ) {
		const next = [...new Set(modules)].filter((id) => !seen.has(id) && !id.includes("/node_modules/"));
		for (const id of next) seen.add(id);
		const found = await Promise.all(next.map((id) => load(id).catch(nothing)));
		const kept = found.findIndex(({ isKept }) => isKept);
		if (kept >= 0) return next[kept];
		// Not those that a plugin makes up, and not those of Node
		modules = found.flatMap(({ imports }) => imports.flatMap((id) => (id && isAbsolute(id) ? id : [])));
	}
	return undefined;
}

/** What a file may import: also a type, or a text that only looks like an import */
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(?:\/\*.*?\*\/\s*)*(["'`])([^"'`\n]+)\1/g;

function mayHaveKeptComponent(code: string): boolean {
	return code.includes("lifetime") && /["'`]run["'`]/.test(code);
}

/** Whether an object has the property `lifetime` with "run" somewhere in its value. Not in a comment or text. */
function hasKeptComponent(code: string): boolean {
	if (!mayHaveKeptComponent(code)) return false;
	return someNode(parseAst(code), (node) => {
		if (node.type !== "Property" || !isObject(node.key)) return false;
		return (node.key.name ?? node.key.value) === "lifetime" && someNode(node.value, isRun);
	});
}

/** A text, or the text of a template */
function isRun({ value }: Record<string, unknown>): boolean {
	return value === "run" || (isObject(value) && value.cooked === "run");
}

function someNode(tree: unknown, test: (node: Record<string, unknown>) => boolean): boolean {
	if (Array.isArray(tree)) return tree.some((child) => someNode(child, test));
	return isObject(tree) && (test(tree) || Object.values(tree).some((child) => someNode(child, test)));
}
