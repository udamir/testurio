/**
 * Whether the test files of a run share one process, as components with `lifetime: "run"` need it.
 */

import { readFile } from "node:fs/promises";
import type { TestProject, TestSpecification } from "vitest/node";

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
