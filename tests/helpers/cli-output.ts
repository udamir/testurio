/**
 * Generates files with the command line generators, compiles them and loads them.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { GrpcSource, OpenApiSource } from "@testurio/cli/config/schema";
import { GrpcGenerator } from "@testurio/cli/generators/grpc/generator";
import { OpenApiGenerator } from "@testurio/cli/generators/openapi/generator";
import type { GeneratedFile } from "@testurio/cli/generators/types";
import { writeGeneratedFiles } from "@testurio/cli/output/writer";
import { createLogger } from "@testurio/cli/utils/logger";
import { API, flattenDiagnosticMessage, ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript/sync";

const ROOT_DIR = path.resolve(__dirname, "../..");
const COMPILER_OPTIONS = {
	target: ScriptTarget.ES2022,
	module: ModuleKind.ESNext,
	moduleResolution: ModuleResolutionKind.Bundler,
	strict: true,
	noEmit: true,
	skipLibCheck: true,
	esModuleInterop: true,
	types: ["node"],
	typeRoots: [path.join(ROOT_DIR, "node_modules/@types")],
	paths: {
		"testurio/internal": [path.join(ROOT_DIR, "packages/core/src/internal.ts")],
		testurio: [path.join(ROOT_DIR, "packages/core/src")],
		"@testurio/protocol-grpc": [path.join(ROOT_DIR, "packages/protocol-grpc/src")],
	},
};

/** A directory below tests/, so that the generated files find zod. */
export class OutputDirectory {
	readonly path: string;

	constructor(name: string) {
		this.path = path.join(ROOT_DIR, "tests", `.temp-${name}`);
	}

	async create(): Promise<void> {
		await this.remove();
		await mkdir(this.path, { recursive: true });
	}

	async remove(): Promise<void> {
		await rm(this.path, { recursive: true, force: true });
	}

	file(name: string): string {
		return path.join(this.path, name);
	}

	async write(name: string, content: string): Promise<string> {
		const file = this.file(name);
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, content, "utf-8");
		return file;
	}

	/** Generates one file and returns its path. */
	async generate(
		input: string | string[],
		name: string,
		options: { openapi?: OpenApiSource["options"]; grpc?: GrpcSource["options"] } = {}
	): Promise<string> {
		const output = this.file(name);
		const primary = Array.isArray(input) ? input[0] : input;
		const context = { rootDir: ROOT_DIR, logger: createLogger({ quiet: true }) };
		let files: GeneratedFile[];
		if (primary.endsWith(".proto")) {
			const source: GrpcSource = { type: "grpc", input, output, options: options.grpc };
			files = await new GrpcGenerator().generate({ ...context, source });
		} else {
			const source: OpenApiSource = { type: "openapi", input: primary, output, options: options.openapi };
			files = await new OpenApiGenerator().generate({ ...context, source });
		}
		await writeGeneratedFiles(files, path.relative(ROOT_DIR, primary), context.logger);
		return output;
	}
}

/** Compiles the files in one program with `strict` and returns the errors as text. */
export function compile(files: string[]): string[] {
	using api = new API();
	const program = api.createProgram(files, COMPILER_OPTIONS);
	const diagnostics = [
		...program.getProgramDiagnostics(),
		...program.getSyntacticDiagnostics(),
		...program.getSemanticDiagnostics(),
		...program.getGlobalDiagnostics(),
	];
	return diagnostics.map((diagnostic) => {
		const text = flattenDiagnosticMessage(diagnostic, "\n");
		const { fileName, startPosition, code } = diagnostic;
		if (!fileName || !startPosition) return text;
		return `${path.basename(fileName)}:${startPosition.line + 1} TS${code} ${text}`;
	});
}

/** A generated schema with what the tests need from it. */
export interface LoadedSchema {
	parse(value: unknown): unknown;
	safeParse(value: unknown): { success: boolean };
}

function isSchema(value: unknown): value is LoadedSchema {
	return typeof value === "object" && value !== null && "safeParse" in value && "parse" in value;
}

/** Imports a generated file and returns a reader for its schemas: `read("operations", "getUser", "response")`. */
export async function loadSchemas(file: string): Promise<(...keys: string[]) => LoadedSchema> {
	const module: unknown = await import(/* @vite-ignore */ pathToFileURL(file).href);
	return (...keys) => {
		let value = module;
		for (const key of keys) {
			if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) {
				throw new Error(`${path.basename(file)} has no ${keys.join(".")}`);
			}
			value = Reflect.get(value, key);
		}
		if (!isSchema(value)) throw new Error(`${keys.join(".")} in ${path.basename(file)} is no schema`);
		return value;
	};
}
