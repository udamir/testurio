import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { OpenApiSource } from "../../config/schema.js";
import { errorText, invalidSpecError, nameConflictError } from "../../errors.js";
import { identifier, lowerFirst } from "../../utils/code.js";
import { NameRegistry } from "../name-registry.js";
import type { Logger } from "../types.js";
import { dropDefaultsOfRequired, nameInputs } from "./defaults.js";
import {
	deriveOperationId,
	listOperations,
	type OpenApiSpec,
	type ParsedOperation,
	primaryStatusCode,
	statusSuffix,
} from "./operations-map.js";
import { protectSlashes } from "./patterns.js";

export interface OrvalResult {
	/** The generated Zod schema code, normalized to use `z` import */
	schemasContent: string;
	/** The names of all exported constants and types in the output */
	exportedNames: Set<string>;
	/** What the names of the schemas of an operation start with, by operationId */
	schemaPrefixes: Map<string, string>;
}

interface GenerateZodOptions {
	/** The spec has schemas that refer to themselves */
	isRecursive: boolean;
	logger: Logger;
}

/**
 * Invoke Orval's programmatic API to generate Zod schemas from an OpenAPI spec.
 * The spec should be pre-bundled (no external $ref).
 */
export async function generateZodSchemas(
	spec: OpenApiSpec,
	operations: ParsedOperation[],
	source: OpenApiSource,
	{ isRecursive, logger }: GenerateZodOptions
): Promise<OrvalResult> {
	const { generate, pascal } = await import("orval");

	const strict = source.options?.zod?.strict;
	if (isRecursive && (strict?.body ?? false) !== (strict?.response ?? false)) {
		logger.warn(
			`${source.input} has recursive schemas. Requests and responses share them, so they follow options.zod.strict.body.`
		);
	}

	// Orval builds names from the operationId. Placeholders keep the name of the operation out of its
	// output, so that ids which are no identifiers, or differ only in a character, cannot break it.
	const placeholders = new OperationPlaceholders(spec);
	const orvalSpec = placeholders.apply(spec, operations);
	protectSlashes(orvalSpec);
	dropDefaultsOfRequired(orvalSpec);

	// Write bundled spec to temp file (Orval reads from disk)
	const tempDir = await mkdtemp(path.join(tmpdir(), "testurio-orval-"));
	const tempSpecPath = path.join(tempDir, "spec.json");
	const tempOutputPath = path.join(tempDir, "generated.ts");

	try {
		await writeFile(tempSpecPath, JSON.stringify(orvalSpec), "utf-8");

		// Orval prints to the console and does not throw for every error. It caches `console.log` at
		// module load (`const log = console.log`), so its output is caught at the process stream level.
		const printed: string[] = [];
		const capture = (chunk: string | Uint8Array): boolean => {
			printed.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
			return true;
		};
		const origStdoutWrite = process.stdout.write;
		const origStderrWrite = process.stderr.write;
		process.stdout.write = capture;
		process.stderr.write = capture;
		try {
			await generate({
				input: {
					target: tempSpecPath,
				},
				output: {
					target: tempOutputPath,
					client: "zod",
					mode: "single",
					// Note: we intentionally do NOT set `biome: true` here. Orval invokes
					// biome via `execa("biome", ...)` with the parent process's cwd; biome
					// then walks up from that cwd, finds the project's biome.json with its
					// `files.includes` filter, and silently skips the temp-file path —
					// resulting in no formatting at all. We format ourselves below with a
					// controlled cwd so biome uses defaults.
					override: {
						zod: {
							// Only shared schemas can refer to themselves
							generateReusableSchemas: isRecursive,
							generateEachHttpStatus: true,
							strict,
							coerce: source.options?.zod?.coerce,
							generate: {
								body: true,
								response: true,
								query: true,
								param: true,
								header: true,
							},
						},
					},
				},
			});
		} catch (err) {
			logger.debug(`Orval error object: ${stringifyError(err)}`);
			throw toCliError(extractOrvalErrorDetail(err), source, err);
		} finally {
			process.stdout.write = origStdoutWrite;
			process.stderr.write = origStderrWrite;
		}

		const orvalOutput = stripVTControlCharacters(printed.join("")).trim();
		if (orvalOutput) logger.debug(`orval: ${orvalOutput}`);

		// Orval prints some errors, such as a pattern that is no regular expression, and writes no file.
		if (!existsSync(tempOutputPath)) {
			throw toCliError(orvalOutput || "Orval produced no output.", source);
		}

		// Read and normalize the generated output
		let schemasContent = await readFile(tempOutputPath, "utf-8");

		// Orval uses `import { z as zod } from 'zod'` or similar patterns.
		// Normalize to use `z` consistently:
		// 1. Remove Orval's import line (we add our own)
		schemasContent = schemasContent.replace(/^import\s.*?from\s+['"]zod['"];?\s*\n?/gm, "").trim();

		// 2. Replace `zod.` with `z.` everywhere but in strings and comments.
		schemasContent = replaceZodNamespace(schemasContent);
		schemasContent = nameInputs(schemasContent, orvalSpec);

		// 3. Put the names of the operations in.
		const renamed = placeholders.rename(schemasContent, operations, source.input, (operation) => {
			const { operationId, method, path } = operation;
			return identifier(pascal(operationId)) || identifier(deriveOperationId(method, path)) || "operation";
		});
		schemasContent = renamed.content;

		// 4. Format with biome if the user's project has it. Without this Orval leaves nested
		//    z.object children at the parent's indent column (syntactically valid
		//    but visually broken). We run biome via stdin with cwd=tempDir so
		//    biome's config discovery walks /tmp upward, finds no biome.json, and
		//    falls back to defaults — bypassing the project's `files.includes`
		//    filter that would otherwise exclude the temp path.
		const biomePath = resolveBiomeBinary();
		if (biomePath) {
			try {
				schemasContent = await formatWithBiome(biomePath, schemasContent, tempDir);
			} catch (err) {
				logger.debug(`Biome formatting failed; using unformatted output. ${errorText(err)}`);
			}
		} else {
			logger.debug("The project does not have @biomejs/biome, so the output of Orval is not formatted.");
		}

		return { schemasContent, exportedNames: renamed.exportedNames, schemaPrefixes: renamed.schemaPrefixes };
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
}

/**
 * Pipe `content` through `biome format --stdin-file-path=...` and return the
 * formatted result. Runs with `cwd=tempCwd` to avoid biome auto-discovering the
 * project's biome.json (whose `files.includes` would skip out-of-project paths).
 * Resolves to the original content if biome exits non-zero or emits empty output.
 */
async function formatWithBiome(biomePath: string, content: string, tempCwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			biomePath,
			["format", "--stdin-file-path=generated.ts", "--indent-style=space", "--indent-width=2", "--line-width=120"],
			{ cwd: tempCwd }
		);

		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		child.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
		child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
		child.on("error", reject);
		child.on("close", (code) => {
			if (code !== 0) {
				const stderr = Buffer.concat(stderrChunks).toString("utf-8").trim();
				reject(new Error(`biome exited with code ${code}: ${stderr}`));
				return;
			}
			const out = Buffer.concat(stdoutChunks).toString("utf-8");
			resolve(out.length > 0 ? out : content);
		});

		child.stdin.end(content);
	});
}

/**
 * Replaces operationIds with placeholders for Orval and puts the real names into its output.
 */
class OperationPlaceholders {
	private readonly token: string;

	constructor(spec: OpenApiSpec) {
		// The token must not occur in the spec, because it is replaced in the whole output
		const text = JSON.stringify(spec).toLowerCase();
		let token = "tstr";
		while (text.includes(token)) token += "x";
		this.token = token;
	}

	/** A copy of the spec with a placeholder for each operationId. */
	apply(spec: OpenApiSpec, operations: ParsedOperation[]): OpenApiSpec {
		const copy = structuredClone(spec);
		const indexes = new Map(operations.map(({ operationId }, index) => [operationId, index]));
		for (const { operation } of listOperations(copy)) {
			const index = indexes.get(operation.operationId ?? "");
			if (index === undefined) continue;
			operation.operationId = `${this.token}${index}op`;
			// A response without content has no schema. An operation needs at least one response.
			const { responses } = operations[index];
			const primary = primaryStatusCode(responses.map(({ code }) => code));
			const described = Object.entries(operation.responses ?? {}).filter(
				([code]) => code === primary || responses.some((response) => response.code === code && response.hasBody)
			);
			if (described.length > 0) operation.responses = Object.fromEntries(described);
		}
		return copy;
	}

	/**
	 * Names every export `{operation}{Suffix}` with a lowercase first letter, such as `getUserResponse`.
	 * When two operations give the same names, the later one gets a number.
	 */
	rename(
		content: string,
		operations: ParsedOperation[],
		file: string,
		baseNameOf: (operation: ParsedOperation) => string
	): { content: string; exportedNames: Set<string>; schemaPrefixes: Map<string, string> } {
		const placeholder = new RegExp(`${this.token}(\\d+)op(\\w*)`, "gi");
		const primarySuffixes = operations.map(({ responses }) => {
			const primary = primaryStatusCode(responses.map(({ code }) => code));
			return primary && `${statusSuffix(primary)}Response`;
		});
		// The schema of the primary response has no status in its name
		const nameSuffix = (index: number, suffix: string): string => {
			const primary = primarySuffixes[index];
			return primary && suffix.startsWith(primary) ? `Response${suffix.slice(primary.length)}` : suffix;
		};

		const registry = new NameRegistry(file);
		for (const name of GLOBALS_IN_SCHEMAS) {
			if (new RegExp(`(?:new |instanceof\\()${name}\\b`).test(content)) registry.declare([name], `the global ${name}`);
		}
		const suffixes = operations.map(() => new Set(["HeaderSchema"]));
		// A type that Orval derives from a component names the component: `type NodeOutput = z.output<typeof Node>`
		for (const [, kind, name, component = name] of content.matchAll(
			/^export (const|type) (\w+)(?: = z\.\w+<typeof (\w+)>)?/gm
		)) {
			const match = new RegExp(placeholder).exec(name);
			if (match) suffixes[Number(match[1])].add(nameSuffix(Number(match[1]), match[2]));
			else registry.declare([kind === "type" ? `type ${name}` : name], `component ${component}`);
		}

		const prefixes = operations.map((operation, index) => {
			const baseName = lowerFirst(baseNameOf(operation));
			const namesOf = (prefix: string) => [...suffixes[index]].map((suffix) => `${prefix}${suffix}`);
			let prefix = baseName;
			for (let number = 2; !registry.areFree(namesOf(prefix)); number++) prefix = `${baseName}${number}`;
			registry.declare(namesOf(prefix), `${operation.method} ${operation.path}`);
			return prefix;
		});

		const renamed = content.replace(placeholder, (_match, digits: string, suffix: string) => {
			const index = Number(digits);
			return `${prefixes[index]}${nameSuffix(index, suffix)}`;
		});
		return {
			content: renamed,
			exportedNames: extractExportedNames(renamed),
			schemaPrefixes: new Map(operations.map(({ operationId }, index) => [operationId, prefixes[index]])),
		};
	}
}

/** Globals that Orval uses in schemas: a component with such a name would hide the global. */
const GLOBALS_IN_SCHEMAS = ["RegExp", "Blob", "File"];

function extractExportedNames(content: string): Set<string> {
	return new Set([...content.matchAll(/^export (?:const|type) (\w+)/gm)].map((match) => match[1]));
}

/** Orval imports zod as `zod`. Strings and comments hold text of the spec and stay as they are. */
function replaceZodNamespace(content: string): string {
	const textOrNamespace = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\bzod\./g;
	return content.replace(textOrNamespace, (match) => (match === "zod." ? "z." : match));
}

/** What Orval reports is about the spec: we pass only options that it knows. */
function toCliError(detail: string, source: OpenApiSource, cause?: unknown): Error {
	const conflict = /refs (\S+) and (\S+) both resolve to the export name "([^"]+)"/.exec(detail);
	if (conflict) return nameConflictError(conflict[3], source.input, conflict[1], conflict[2]);
	return invalidSpecError(source.input, [`Orval failed to generate Zod schemas: ${detail}`], cause);
}

let biomeBinaryCache: string | null | undefined;

/**
 * Walk the `err.cause` chain and join each link's message with `caused by:`.
 * Orval often nests its real failure inside an outer error wrapper.
 */
function extractOrvalErrorDetail(err: unknown): string {
	if (err instanceof Error) {
		const chain: string[] = [err.message];
		let cur: unknown = err.cause;
		while (cur instanceof Error) {
			chain.push(cur.message);
			cur = cur.cause;
		}
		return chain.join("\n  caused by: ");
	}
	return String(err);
}

/**
 * Stringify a caught error for debug logging. JSON.stringify drops Error fields
 * (name/message/stack) and chokes on cycles, so we copy the visible fields and
 * fall back to `String(err)` if anything blows up.
 */
function stringifyError(err: unknown): string {
	if (err instanceof Error) {
		try {
			return JSON.stringify(
				{ name: err.name, message: err.message, stack: err.stack, cause: err.cause },
				replaceCircular()
			);
		} catch {
			return `${err.name}: ${err.message}`;
		}
	}
	try {
		return JSON.stringify(err);
	} catch {
		return String(err);
	}
}

function replaceCircular(): (key: string, value: unknown) => unknown {
	const seen = new WeakSet<object>();
	return (_key, value) => {
		if (typeof value === "object" && value !== null) {
			if (seen.has(value)) return "[Circular]";
			seen.add(value);
		}
		return value;
	};
}

/**
 * The path of the `biome` binary of the user's project, or null if the project does not have
 * `@biomejs/biome`. The CLI does not install Biome itself. Cached after the first call.
 */
function resolveBiomeBinary(): string | null {
	if (biomeBinaryCache !== undefined) return biomeBinaryCache;
	try {
		const req = createRequire(path.join(process.cwd(), "noop.js"));
		const pkgJsonPath = req.resolve("@biomejs/biome/package.json");
		const pkgDir = path.dirname(pkgJsonPath);
		const binPath = path.join(pkgDir, "bin", "biome");
		biomeBinaryCache = existsSync(binPath) ? binPath : null;
	} catch {
		biomeBinaryCache = null;
	}
	return biomeBinaryCache;
}
