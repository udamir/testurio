import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultLoaders } from "cosmiconfig";
import { errorText, typeScriptConfigError } from "../errors.js";

/**
 * Loads a config with the type stripping of Node.js. What Node.js refuses, for example an enum, goes to the loader
 * of cosmiconfig, which needs the compiler API of TypeScript 5 or 6.
 */
export async function loadTypeScript(filepath: string, content: string): Promise<unknown> {
	try {
		return await importTypeScript(filepath);
	} catch (error) {
		if (!isRefusal(error)) throw withPlace(error);
		return await compileTypeScript(filepath, content, error);
	}
}

async function importTypeScript(filepath: string): Promise<unknown> {
	// A new URL each time, because Node.js never reads a module again
	const query = `?${randomUUID()}`;
	// Always an ES module, also in a CommonJS project: Node.js would refuse `export default` there
	const hooks = registerHooks({
		load: (url, context, nextLoad) =>
			nextLoad(url, url.endsWith(query) ? { ...context, format: "module-typescript" } : context),
	});
	try {
		const module: { default?: unknown } = await import(pathToFileURL(filepath).href + query);
		return module.default;
	} finally {
		hooks.deregister();
	}
}

async function compileTypeScript(filepath: string, content: string, refusal: unknown): Promise<unknown> {
	try {
		return await defaultLoaders[".ts"](filepath, content);
	} catch (error) {
		const reason = errorText(withPlace(refusal));
		// No TypeScript, or one without the compiler API
		if (/Cannot find package 'typescript'|typescript\.\w+ is not a function/.test(errorText(error))) {
			throw typeScriptConfigError(filepath, reason, refusal);
		}
		// The loader compiles into a temporary file next to the config
		const second = errorText(error).replace(/(\.ts)\.[\da-f-]{36}\.mjs/g, "$1");
		if (second === errorText(refusal)) throw withPlace(refusal);
		throw new Error(`${reason}\n  Compiled with the typescript package: ${second}`, { cause: error });
	}
}

/** The file did not start: its code, or that of an import, cannot run as it is. A plain syntax error is a mistake. */
function isRefusal(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const code = "code" in error ? String(error.code) : "";
	if (code === "ERR_INVALID_TYPESCRIPT_SYNTAX") return false;
	return error instanceof SyntaxError || code.startsWith("ERR_");
}

/** Node.js has file and line of a syntax error only in the stack. The file can be an import of the config. */
function withPlace(error: unknown): unknown {
	if (!(error instanceof SyntaxError)) return error;
	const place = /^(file:[^?\n]*)(?:\?.*)?:(\d+)\n/.exec(error.stack ?? "");
	return place ? new Error(`${error.message}\n  at ${fileURLToPath(place[1])}:${place[2]}`, { cause: error }) : error;
}
