import { existsSync } from "node:fs";
import path from "node:path";
import type { OpenApiSource } from "../../config/schema.js";
import { inputError } from "../../errors.js";
import type { GeneratedFile, Generator, GeneratorContext } from "../types.js";
import {
	assertNoOperationIdCollisions,
	buildOperationsMap,
	extractOperations,
	synthesizeOperationIds,
} from "./operations-map.js";
import { generateZodSchemas } from "./orval-bridge.js";
import { bundleOpenApiSpec, readOpenApiSpec } from "./ref-bundler.js";
import { validateOpenApiSpec } from "./validator.js";

export class OpenApiGenerator implements Generator<OpenApiSource> {
	readonly name = "openapi";

	async generate(context: GeneratorContext<OpenApiSource>): Promise<GeneratedFile[]> {
		const source = context.source;
		const inputPath = path.resolve(context.rootDir, source.input);
		if (!source.output) {
			throw new Error("Output path is required. This is resolved by the CLI before calling the generator.");
		}
		const outputPath = path.resolve(context.rootDir, source.output);

		// Validate input exists
		if (!existsSync(inputPath)) {
			throw inputError(source.input, "file not found");
		}

		context.logger.info("Reading OpenAPI spec...");

		// Step 1: Read the spec, then bundle it (resolves external $ref)
		await readOpenApiSpec(inputPath);
		const spec = await bundleOpenApiSpec(inputPath);

		// Step 1.4: Validate the bundled spec. Surfaces every schema/spec issue in
		// one aggregated error so the user doesn't fix-rerun-repeat. Runs before
		// operationId synthesis so error messages reference the user's original
		// spec shape, not our synthesized one.
		context.logger.info("Validating OpenAPI spec...");
		const { isRecursive } = await validateOpenApiSpec(spec, source);

		// Step 1.5: Synthesize missing operationIds
		const synthesized = synthesizeOperationIds(spec);
		assertNoOperationIdCollisions(spec, source.input);

		if (synthesized.length > 0) {
			const example = synthesized[0];
			context.logger.info(
				`Synthesized ${synthesized.length} operationId(s) from path+method ` +
					`(example: ${example.method} ${example.path} → ${example.operationId})`
			);
		}

		// Step 2: Parse operations from spec
		const operations = extractOperations(spec, context.logger);
		context.logger.debug(`Found ${operations.length} operations`);

		// Step 3: Generate Zod schemas via Orval
		context.logger.info("Generating Zod schemas...");
		const orvalResult = await generateZodSchemas(spec, operations, source, { isRecursive, logger: context.logger });
		context.logger.debug(
			`Found ${orvalResult.exportedNames.size} schema exports: ${[...orvalResult.exportedNames].join(", ")}`
		);

		// Step 4: Build operations map and service type
		const result = buildOperationsMap(spec, operations, orvalResult.exportedNames, orvalResult.schemaPrefixes);

		// Step 5: Assemble output
		const sections: string[] = ["import { z } from 'zod';", ""];

		// Add Orval-generated Zod schemas (already normalized to use `z.`)
		if (orvalResult.schemasContent.trim()) {
			sections.push("// ===== Zod Schema =====");
			sections.push("");
			sections.push(orvalResult.schemasContent);
			sections.push("");
		}

		if (result.headerSchema) {
			sections.push(result.headerSchema);
			sections.push("");
		}

		if (source.options?.operationsMap !== false) {
			sections.push(result.operationsMap);
			sections.push("");
			// Both are derived from `operations`
			sections.push(result.serviceInterface);
			sections.push("");
			sections.push(result.typeHelpers);
			sections.push("");
		}

		return [
			{
				path: outputPath,
				content: sections.join("\n"),
			},
		];
	}
}
