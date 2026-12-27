import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { errorText, inputError } from "../errors.js";
import type { RunConfig } from "./run-schema.js";

// --- Source type detection ---

export const OPENAPI_EXTENSIONS = [".yaml", ".yml", ".json"];
export const PROTO_EXTENSIONS = [".proto"];
export const SUPPORTED_EXTENSIONS = [...OPENAPI_EXTENSIONS, ...PROTO_EXTENSIONS];

export function detectSourceType(filePath: string): "openapi" | "grpc" {
	const ext = path.extname(filePath).toLowerCase();
	if (OPENAPI_EXTENSIONS.includes(ext)) return "openapi";
	if (PROTO_EXTENSIONS.includes(ext)) return "grpc";
	throw inputError(filePath, `Cannot determine source type from the extension "${ext}"`);
}

// --- Directory input resolution ---

export function resolveInputs(inputs: string[]): string[] {
	const resolved: string[] = [];
	for (const input of inputs) {
		const stat = fs.statSync(input, { throwIfNoEntry: false });
		if (stat?.isDirectory()) {
			const entries = fs.readdirSync(input);
			const supported = entries
				.filter((entry) => SUPPORTED_EXTENSIONS.includes(path.extname(entry).toLowerCase()))
				.sort()
				.map((entry) => path.join(input, entry));
			if (supported.length === 0) {
				throw inputError(input, "No supported files found in the directory");
			}
			resolved.push(...supported);
		} else {
			resolved.push(input);
		}
	}
	return resolved;
}

// --- Zod schemas ---

const zodOptionsSchema = z
	.strictObject({
		strict: z
			.strictObject({
				response: z.boolean().optional(),
				body: z.boolean().optional(),
			})
			.optional(),
		coerce: z
			.strictObject({
				query: z.boolean().optional(),
				params: z.boolean().optional(),
			})
			.optional(),
	})
	.optional();

const openApiSourceSchema = z.strictObject({
	type: z.literal("openapi"),
	input: z.string(),
	output: z.string().optional(),
	options: z
		.strictObject({
			zod: zodOptionsSchema,
			operationsMap: z.boolean().default(true),
		})
		.optional(),
});

const grpcSourceSchema = z.strictObject({
	type: z.literal("grpc"),
	input: z.union([z.string(), z.array(z.string())]),
	output: z.string().optional(),
	options: z
		.strictObject({
			services: z.array(z.string()).optional(),
			streaming: z.boolean().default(true),
			includeDirs: z.array(z.string()).optional(),
			metadata: z
				.strictObject({
					optionName: z.string().default("required_headers"),
				})
				.optional(),
		})
		.optional(),
});

const sourceWithAutoDetect = z.preprocess(
	(val, context) => {
		if (typeof val === "object" && val !== null && !("input" in val)) {
			context.addIssue({ code: "custom", path: ["input"], message: "Required: path of a specification" });
			return z.NEVER;
		}
		if (typeof val === "object" && val !== null && "input" in val) {
			const rec = val as Record<string, unknown>;
			if (!("type" in rec) || rec.type === undefined) {
				const input = rec.input;
				const primaryInput = Array.isArray(input) ? String(input[0]) : String(input);
				try {
					return { ...rec, type: detectSourceType(primaryInput) };
				} catch (error) {
					context.addIssue({ code: "custom", path: ["input"], message: errorText(error) });
					return z.NEVER;
				}
			}
		}
		return val;
	},
	z.discriminatedUnion("type", [openApiSourceSchema, grpcSourceSchema])
);

const generateConfigSchema = z.strictObject({
	sources: z.array(sourceWithAutoDetect),
});

export const configSchema = z.strictObject({
	generate: generateConfigSchema.optional(),
	/** Checked by `testurio run`, the only command that reads it: see run-schema.ts */
	run: z.custom<RunConfig>(() => true).optional(),
});

export type OpenApiSource = z.infer<typeof openApiSourceSchema>;
export type GrpcSource = z.infer<typeof grpcSourceSchema>;
export type GenerateConfig = z.infer<typeof generateConfigSchema>;
export type Config = z.infer<typeof configSchema>;

// --- User-facing input types (no `type` field) ---

export type SourceInput = {
	input: string | string[];
	output?: string;
	options?: Record<string, unknown>;
};

export type ConfigInput = {
	generate?: {
		sources: SourceInput[];
	};
	run?: RunConfig;
};

export function defineConfig(config: ConfigInput): ConfigInput {
	return config;
}
