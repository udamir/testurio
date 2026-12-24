import { readFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "api-ref-bundler";
import YAML from "yaml";
import { CliError, errorText, invalidSpecError, parseError } from "../../errors.js";
import type { OpenApiSpec } from "./operations-map.js";

/**
 * Bundle an OpenAPI spec, resolving all external $ref references into a single
 * self-contained document. Specs without external refs pass through unchanged.
 */
export async function bundleOpenApiSpec(specPath: string): Promise<OpenApiSpec> {
	const resolvedPath = path.resolve(specPath);
	const specDir = path.dirname(resolvedPath);

	const resolver = async (sourcePath: string): Promise<object> => {
		const filePath = path.isAbsolute(sourcePath) ? sourcePath : path.resolve(specDir, sourcePath);

		const content = await readFile(filePath, "utf-8");
		return parseSpecContent(content, filePath);
	};

	try {
		const bundled: OpenApiSpec = await bundle(resolvedPath, resolver);
		return bundled;
	} catch (err) {
		// Parse errors thrown by `parseSpecContent` are already file-tagged — pass through.
		if (err instanceof CliError) throw err;
		throw invalidSpecError(specPath, [`Failed to bundle OpenAPI spec: ${errorText(err)}`], err);
	}
}

/**
 * Read and parse an OpenAPI spec file (YAML or JSON).
 */
export async function readOpenApiSpec(specPath: string): Promise<OpenApiSpec> {
	const content = await readFile(specPath, "utf-8");
	const document = parseSpecContent(content, specPath);
	assertOpenApiDocument(document, specPath);
	return document;
}

/** Checks that the file is an OpenAPI 3 document at all. The validator checks the rest. */
function assertOpenApiDocument(document: unknown, specPath: string): asserts document is OpenApiSpec {
	const refuse = (reason: string) => invalidSpecError(specPath, [reason]);

	if (document === null || document === undefined) throw refuse("The file is empty.");
	if (Array.isArray(document)) throw refuse("The file holds a list, not an OpenAPI document.");
	if (typeof document !== "object") throw refuse("The file holds a single value, not an OpenAPI document.");
	if ("swagger" in document) {
		throw refuse(`Swagger ${document.swagger} is not supported. Convert the document to OpenAPI 3.`);
	}
	if (!("openapi" in document)) throw refuse("The file has no openapi field, so it is not an OpenAPI document.");
	if (!/^3\./.test(String(document.openapi))) {
		throw refuse(`OpenAPI version ${document.openapi} is not supported. Supported: 3.x.`);
	}
}

/** `YAML` or `JSON`, by the extension: everything that is not .json is read as YAML. */
export function specLanguage(filePath: string): "YAML" | "JSON" {
	return path.extname(filePath).toLowerCase() === ".json" ? "JSON" : "YAML";
}

function parseSpecContent(content: string, filePath: string) {
	const language = specLanguage(filePath);
	try {
		return language === "JSON" ? JSON.parse(content) : YAML.parse(content);
	} catch (err) {
		throw parseError({ language, file: filePath, ...locateError(err, content) }, errorText(err), err);
	}
}

interface YamlErrorLike {
	linePos?: Array<{ line: number; col: number }>;
}

function locateError(err: unknown, content: string): { line: number; column: number } | undefined {
	// `yaml` library: errors expose `linePos` with line/col entries.
	if (typeof err === "object" && err !== null) {
		const yamlPos = (err as YamlErrorLike).linePos?.[0];
		if (yamlPos) return { line: yamlPos.line, column: yamlPos.col };
	}

	// JSON.parse: "Unexpected token … in JSON at position N"
	if (err instanceof SyntaxError) {
		const m = /position (\d+)/.exec(err.message);
		if (m) return offsetToLineCol(content, Number(m[1]));
	}
	return undefined;
}

function offsetToLineCol(content: string, offset: number): { line: number; column: number } {
	const before = content.slice(0, offset).split("\n");
	return { line: before.length, column: before[before.length - 1].length + 1 };
}
