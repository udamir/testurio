import fs from "node:fs";
import path from "node:path";
import { cosmiconfig } from "cosmiconfig";
import { CliError, configError, errorText, inputError } from "../errors.js";
import type { RunConfig } from "./run-schema.js";
import { type Config, configSchema, SUPPORTED_EXTENSIONS } from "./schema.js";
import { loadTypeScript } from "./ts-loader.js";

const MODULE_NAME = "testurio";

interface ReadConfig {
	raw: unknown;
	filepath: string;
}

/** undefined: there is none in the current folder. A path that does not exist is an error */
async function readConfig(configPath?: string): Promise<ReadConfig | undefined> {
	const explorer = cosmiconfig(MODULE_NAME, {
		searchPlaces: [
			`${MODULE_NAME}.config.ts`,
			`${MODULE_NAME}.config.js`,
			`${MODULE_NAME}.config.mjs`,
			`${MODULE_NAME}.config.cjs`,
			`${MODULE_NAME}.config.json`,
			`${MODULE_NAME}.config.yaml`,
			`${MODULE_NAME}.config.yml`,
		],
		loaders: { ".ts": loadTypeScript },
	});

	if (configPath && !fs.existsSync(configPath)) throw configError(configPath, "Config file not found");

	const result = await (configPath ? explorer.load(path.resolve(configPath)) : explorer.search()).catch(
		(error: unknown) => {
			if (error instanceof CliError) throw error;
			throw configError(filepathOf(error) ?? configPath ?? process.cwd(), errorText(error), [], error);
		}
	);

	if (!result) return undefined;
	if (result.isEmpty) throw configError(result.filepath, "The config file is empty");
	return { raw: result.config?.default ?? result.config, filepath: result.filepath };
}

/** The section `run`. undefined: there is no config, or it has no such section */
export async function loadRunConfig(configPath?: string): Promise<RunConfig | undefined> {
	const file = await readConfig(configPath);
	if (!file) return undefined;
	// Loaded on demand: it uses testurio itself, which `generate` does not need
	const { checkRunConfig } = await import("./run-schema.js");
	const { config, issues } = checkRunConfig(file.raw, path.extname(file.filepath));
	if (issues.length > 0) throw invalidConfig(file.filepath, issues);
	return config;
}

function invalidConfig(filepath: string, issues: string[]): CliError {
	return configError(filepath, `Invalid config\n${issues.map((issue) => `  - ${issue}`).join("\n")}`, issues);
}

export async function loadConfig(configPath?: string): Promise<{ config: Config; filepath: string }> {
	const file = await readConfig(configPath);
	if (!file) throw configError(process.cwd(), "No config file found");
	const { raw: rawConfig, filepath } = file;
	const configDir = path.dirname(filepath);

	// Expand directory inputs before Zod parsing (directories have no file extension
	// and would fail detectSourceType in z.preprocess)
	const expandedConfig = expandDirectorySources(rawConfig, configDir);

	const parsed = configSchema.safeParse(expandedConfig);

	if (!parsed.success) {
		const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`);
		throw invalidConfig(filepath, issues);
	}

	const config = resolveConfigPaths(parsed.data, configDir);

	return { config, filepath };
}

/** cosmiconfig puts the path of the file that it could not load on the error. */
function filepathOf(error: unknown): string | undefined {
	if (!(error instanceof Error) || !("filepath" in error)) return undefined;
	return typeof error.filepath === "string" ? error.filepath : undefined;
}

export function expandDirectorySources(rawConfig: unknown, configDir: string): unknown {
	if (typeof rawConfig !== "object" || rawConfig === null) return rawConfig;
	const config = rawConfig as Record<string, unknown>;
	if (!config.generate || typeof config.generate !== "object") return rawConfig;
	const generate = config.generate as Record<string, unknown>;
	if (!Array.isArray(generate.sources)) return rawConfig;

	const expandedSources: unknown[] = [];

	for (const source of generate.sources) {
		if (typeof source !== "object" || source === null || !("input" in source)) {
			expandedSources.push(source);
			continue;
		}
		const s = source as Record<string, unknown>;
		const input = s.input;

		if (typeof input !== "string") {
			// Array input (gRPC multi-file) — pass through
			expandedSources.push(source);
			continue;
		}

		const resolvedInput = path.resolve(configDir, input);
		const stat = fs.statSync(resolvedInput, { throwIfNoEntry: false });

		if (!stat?.isDirectory()) {
			// Regular file — pass through
			expandedSources.push(source);
			continue;
		}

		// Directory: scan for supported files
		const entries = fs.readdirSync(resolvedInput);
		const supported = entries.filter((e) => SUPPORTED_EXTENSIONS.includes(path.extname(e).toLowerCase())).sort();

		if (supported.length === 0) {
			throw inputError(input, "No supported files found in the directory");
		}

		for (const file of supported) {
			const filePath = path.join(input, file); // keep relative — resolveConfigPaths handles it
			const expanded: Record<string, unknown> = { input: filePath };

			// Inherit output as directory: append {basename}.schema.ts
			if (s.output) {
				const base = path.basename(file, path.extname(file));
				expanded.output = path.join(String(s.output), `${base}.schema.ts`);
			}

			// Inherit options
			if (s.options) expanded.options = s.options;

			expandedSources.push(expanded);
		}
	}

	return {
		...config,
		generate: { ...generate, sources: expandedSources },
	};
}

function resolveConfigPaths(config: Config, configDir: string): Config {
	if (!config.generate) return config;

	const sources = config.generate.sources.map((source) => {
		const resolved = { ...source };

		if (typeof resolved.input === "string") {
			resolved.input = path.resolve(configDir, resolved.input);
		} else if (Array.isArray(resolved.input)) {
			resolved.input = resolved.input.map((p) => path.resolve(configDir, p));
		}

		if (resolved.output) {
			resolved.output = path.resolve(configDir, resolved.output);
		}

		if (resolved.type === "grpc" && resolved.options?.includeDirs) {
			resolved.options = {
				...resolved.options,
				includeDirs: resolved.options.includeDirs.map((d) => path.resolve(configDir, d)),
			};
		}

		return resolved;
	});

	return {
		...config,
		generate: { sources },
	};
}
