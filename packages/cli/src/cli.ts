import { existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import { version } from "../package.json";
import { loadConfig } from "./config/loader.js";
import type { GrpcSource, OpenApiSource } from "./config/schema.js";
import { detectSourceType, resolveInputs } from "./config/schema.js";
import { CliError, errorText, outputError } from "./errors.js";
import type { GeneratedFile, Logger } from "./generators/types.js";
import { assertWritable, displayPath, writeGeneratedFiles } from "./output/writer.js";
import { RunCommand } from "./run/command.js";
import { createLogger } from "./utils/logger.js";

export function createCli(): Command {
	const program = new Command();

	program.name("testurio").description("Testurio CLI - Generate type-safe schemas for testing").version(version);

	program
		.command("generate")
		.description("Generate TypeScript types and Zod schemas from API specifications")
		.argument("[inputs...]", "Input files or directories (.yaml, .yml, .json for OpenAPI; .proto for gRPC)")
		.option("-c, --config <path>", "Path to config file")
		.option("-o, --output <path>", "Output file or directory (default: {input}.schema.ts)")
		.option("--quiet", "Suppress non-error output")
		.option("--verbose", "Enable debug output")
		.action(async (inputs: string[], options) => {
			const logger = createLogger(options);
			await runCommand(logger, () => runGenerate(inputs, options, logger));
		});

	program
		.command("init")
		.description("Create a starter testurio.config.ts")
		.action(async () => {
			const logger = createLogger();
			await runCommand(logger, () => runInit(logger));
		});

	// Its options may have the names of ours, and it reads what stands behind `--` itself
	program.enablePositionalOptions();
	program.addCommand(
		new RunCommand(program, async (run) => {
			let mustExit = true;
			await runCommand(createLogger(), async () => {
				({ mustExit } = await run());
			});
			if (mustExit) await exitNow();
		})
	);

	return program;
}

/** Runs a command. This is the only place that prints an error and sets the exit code. */
async function runCommand(logger: Logger, run: () => Promise<void>): Promise<void> {
	try {
		await run();
	} catch (error) {
		reportError(logger, error);
		process.exitCode = 1;
	}
}

/** The config of the user may keep the process alive. What is printed arrives first. */
async function exitNow(): Promise<void> {
	const streams = [process.stdout, process.stderr];
	await Promise.all(streams.map((stream) => new Promise<void>((resolve) => stream.write("", () => resolve()))));
	process.exit();
}

function reportError(logger: Logger, error: unknown): void {
	logger.error(errorText(error), error instanceof CliError ? error.code : undefined);
}

interface GenerateOptions {
	config?: string;
	output?: string;
	quiet?: boolean;
	verbose?: boolean;
}

type Source = OpenApiSource | GrpcSource;
type SourceWithOutput = Source & { output: string };

async function runGenerate(inputs: string[], options: GenerateOptions, logger: Logger): Promise<void> {
	const sources = await loadSources(inputs, options, logger);
	assertDistinctOutputs(sources);

	// Everything is generated before the first file is written
	const generated: Array<{ files: GeneratedFile[]; source: Source }> = [];
	const failures: Array<{ source: Source; error: unknown }> = [];
	for (const source of sources) {
		try {
			generated.push({ source, files: await generateFromSource(source, options, logger) });
		} catch (error) {
			failures.push({ source, error });
		}
	}

	for (const { files } of generated) {
		for (const file of files) assertWritable(file.path);
	}
	for (const { source, files } of generated) {
		await writeGeneratedFiles(files, primaryInput(source), logger);
	}

	if (sources.length === 1 && failures.length === 1) throw failures[0].error;
	for (const { error } of failures) reportError(logger, error);
	if (failures.length > 0) {
		const names = failures.map(({ source }) => displayPath(path.resolve(primaryInput(source))));
		throw new Error(`${failures.length} of ${sources.length} sources failed: ${names.join(", ")}`);
	}
}

async function loadSources(inputs: string[], options: GenerateOptions, logger: Logger): Promise<SourceWithOutput[]> {
	if (inputs.length > 0) return buildSourcesFromInputs(inputs, options.output);

	const { config, filepath } = await loadConfig(options.config);
	logger.info(`Using config: ${filepath}`);

	const sources = config.generate?.sources ?? [];
	if (sources.length === 0) logger.warn("No sources defined in config. Nothing to generate.");
	return sources.map((source) => ({ ...source, output: source.output ?? resolveOutputPath(source.input) }));
}

function primaryInput(source: Source): string {
	return typeof source.input === "string" ? source.input : source.input[0];
}

function assertDistinctOutputs(sources: SourceWithOutput[]): void {
	const inputs = new Map<string, string>();
	for (const source of sources) {
		const output = path.resolve(source.output);
		const input = displayPath(path.resolve(primaryInput(source)));
		const first = inputs.get(output);
		if (first !== undefined) throw outputError(displayPath(output), `it is the output of ${first} and of ${input}`);
		inputs.set(output, input);
	}
}

export function buildSourcesFromInputs(inputs: string[], output?: string): SourceWithOutput[] {
	if (inputs.length === 0) return [];

	const resolvedFiles = resolveInputs(inputs);
	if (output && resolvedFiles.length > 1 && existsSync(output) && !statSync(output).isDirectory()) {
		throw outputError(output, `it is a file, but ${resolvedFiles.length} inputs need a directory`);
	}

	return resolvedFiles.map((input) => {
		const type = detectSourceType(input);
		let resolvedOutput: string;

		if (output) {
			if (resolvedFiles.length > 1) {
				const base = path.basename(input, path.extname(input));
				resolvedOutput = path.join(output, `${base}.schema.ts`);
			} else {
				resolvedOutput = output;
			}
		} else {
			resolvedOutput = resolveOutputPath(input);
		}

		if (type === "openapi") {
			return { type, input, output: resolvedOutput };
		}
		return { type, input, output: resolvedOutput };
	});
}

export function resolveOutputPath(input: string | string[]): string {
	const primaryInput = Array.isArray(input) ? input[0] : input;
	const dir = path.dirname(primaryInput);
	const base = path.basename(primaryInput, path.extname(primaryInput));
	return path.join(dir, `${base}.schema.ts`);
}

async function generateFromSource(source: Source, options: GenerateOptions, logger: Logger): Promise<GeneratedFile[]> {
	logger.info(
		`Generating from ${source.type}: ${typeof source.input === "string" ? source.input : source.input.join(", ")}`
	);
	const context = {
		rootDir: process.cwd(),
		logger: createLogger({ quiet: options.quiet, verbose: options.verbose, prefix: source.type }),
	};

	// Loaded on demand: each generator has a large dependency
	if (source.type === "openapi") {
		const { OpenApiGenerator } = await import("./generators/openapi/generator.js");
		return new OpenApiGenerator().generate({ ...context, source });
	}
	const { GrpcGenerator } = await import("./generators/grpc/generator.js");
	return new GrpcGenerator().generate({ ...context, source });
}

async function runInit(logger: Logger): Promise<void> {
	const configPath = path.resolve(process.cwd(), "testurio.config.ts");

	if (existsSync(configPath)) {
		logger.warn(`Config file already exists: ${configPath}`);
		logger.info("Delete it first if you want to regenerate.");
		return;
	}

	const template = `import { defineConfig } from '@testurio/cli';

export default defineConfig({
  generate: {
    sources: [
      {
        input: './api/openapi.yaml',    // OpenAPI spec (auto-detected from .yaml)
      },
      {
        input: './proto/service.proto',  // Proto file (auto-detected from .proto)
      },
    ],
  },
  // For "testurio run", which needs @testurio/vitest and vitest
  // run: {
  //   include: ['tests/**/*.test.ts'],
  //   timeout: 30_000,                 // for one test case, in ms
  //   failOnWarnings: true,
  //   view: 'plain',                   // no live view of the running tests
  // },
});
`;

	await writeFile(configPath, template, "utf-8");
	logger.success(`Created ${configPath}`);
	logger.info("");
	logger.info("Next steps:");
	logger.info("  1. Update the input paths in testurio.config.ts");
	logger.info("  2. Run: testurio generate");
}
