import SwaggerParser from "@apidevtools/swagger-parser";
import type { OpenApiSource } from "../../config/schema.js";
import { type CliError, errorText, invalidSpecError, parseError } from "../../errors.js";
import { listOperations, type OpenApiSpec, operationParameters } from "./operations-map.js";
import { specLanguage } from "./ref-bundler.js";
import { assertReferencesResolve, CircularReferenceError } from "./references.js";

interface AjvErrorLike {
	instancePath?: string;
	dataPath?: string;
	message?: string;
}

interface ValidatorErrorLike {
	message?: string;
	details?: AjvErrorLike[];
}

/**
 * Validate a bundled OpenAPI spec. Throws an aggregated Error listing every
 * issue found. Returns silently when the spec is valid.
 *
 * swagger-parser's schema validator uses Ajv with `allErrors: true`, so a
 * single throw carries every Ajv error in `err.details`. We surface them as
 * a numbered, JSON-pointer-tagged list so the user can fix all issues in one
 * pass instead of fix-rerun-repeat.
 *
 * @returns whether schemas of the spec refer to themselves
 */
export async function validateOpenApiSpec(spec: OpenApiSpec, source: OpenApiSource): Promise<{ isRecursive: boolean }> {
	const parser = new SwaggerParser();
	try {
		// structuredClone: swagger-parser mutates its input during dereferencing.
		// The bundled spec is reused downstream (Orval, extractOperations), so we
		// must not let validator-side mutations leak.
		// resolve.external = false: external $refs were already inlined by
		// api-ref-bundler. Re-resolving would trigger fs/network IO and obscure
		// the real validation issue.
		await parser.validate(structuredClone(spec) as never, {
			dereference: { circular: "ignore" },
			resolve: { external: false },
		});
	} catch (err) {
		throw toCliError(err, source);
	}

	try {
		assertReferencesResolve(spec);
	} catch (err) {
		if (!(err instanceof CircularReferenceError)) throw err;
		throw parseError({ language: specLanguage(source.input), file: source.input }, err.message, err);
	}

	const undeclared = findUndeclaredPathParameters(spec);
	if (undeclared.length > 0) throw invalidSpecError(source.input, undeclared);

	return { isRecursive: parser.$refs.circular };
}

/** The schema of OpenAPI cannot express that every `{name}` of a path needs a parameter. */
function findUndeclaredPathParameters(spec: OpenApiSpec): string[] {
	return listOperations(spec).flatMap((entry) => {
		const declared = operationParameters(spec, entry).filter((parameter) => parameter.in === "path");
		const names = new Set(declared.map((parameter) => parameter.name));
		return [...entry.path.matchAll(/\{([^{}]+)\}/g)]
			.map((match) => match[1])
			.filter((name) => !names.has(name))
			.map((name) => `${entry.method.toUpperCase()} ${entry.path}: path parameter "${name}" is not declared`);
	});
}

function toCliError(err: unknown, source: OpenApiSource): CliError {
	const issues = collectIssues(err);
	return invalidSpecError(source.input, issues.length > 0 ? issues : [errorText(err)], err);
}

function collectIssues(err: unknown): string[] {
	if (!isValidatorErrorLike(err)) return [];

	if (Array.isArray(err.details) && err.details.length > 0) {
		return dedupe(err.details.filter(isUserFacingIssue).map(formatAjvIssue));
	}
	return err.message ? [err.message] : [];
}

/**
 * Drop noisy companion errors that fire on every OpenAPI position where a
 * Reference is allowed but the user wrote an inline object. Each such position
 * carries two false positives ("must have required property '$ref'" and
 * "must match exactly one schema in oneOf") alongside the real issue. Keeping
 * them would triple the user-facing error count for no signal.
 */
function isUserFacingIssue(e: AjvErrorLike): boolean {
	if (e.message === "must match exactly one schema in oneOf") return false;
	if (e.message === "must have required property '$ref'") return false;
	return true;
}

function dedupe(items: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const i of items) {
		if (seen.has(i)) continue;
		seen.add(i);
		out.push(i);
	}
	return out;
}

function formatAjvIssue(e: AjvErrorLike): string {
	// Ajv's `instancePath` is the JSON pointer to the offending node (e.g.
	// "/paths/~1pets/get/responses/200"). Older Ajv versions used `dataPath`.
	const path = e.instancePath || e.dataPath || "";
	const msg = e.message ?? "Unknown validation error";
	return path ? `${path}: ${msg}` : msg;
}

function isValidatorErrorLike(err: unknown): err is ValidatorErrorLike {
	return typeof err === "object" && err !== null;
}
