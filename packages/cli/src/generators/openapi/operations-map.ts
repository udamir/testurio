import { nameConflictError } from "../../errors.js";
import { identifier, propertyKey, quote, upperFirst } from "../../utils/code.js";
import type { Logger } from "../types.js";
import { resolveReference } from "./references.js";

export interface OpenApiSpec {
	info?: { title?: string };
	paths?: Record<string, OpenApiPathItem>;
	components?: Record<string, unknown>;
}

type OpenApiPathItem = Partial<Record<HttpMethod, OpenApiOperation>> & {
	parameters?: OpenApiParameter[];
};

interface OpenApiOperation {
	operationId?: string;
	parameters?: OpenApiParameter[];
	requestBody?: OpenApiRequestBody;
	responses?: Record<string, OpenApiResponse>;
}

interface OpenApiRequestBody {
	content?: Record<string, { schema?: SchemaRef }>;
	required?: boolean;
}

interface OpenApiResponse {
	description?: string;
	content?: Record<string, { schema?: SchemaRef }>;
}

interface OpenApiParameter {
	name: string;
	in: "query" | "path" | "header" | "cookie";
	required?: boolean;
	schema?: SchemaRef;
}

interface SchemaRef {
	$ref?: string;
	type?: string;
	items?: SchemaRef;
	properties?: Record<string, SchemaRef>;
	required?: string[];
	allOf?: SchemaRef[];
	oneOf?: SchemaRef[];
	anyOf?: SchemaRef[];
	format?: string;
	enum?: unknown[];
}

export interface ParsedOperation {
	operationId: string;
	method: string;
	path: string;
	queryParams: OpenApiParameter[];
	headerParams: OpenApiParameter[];
	pathParams: OpenApiParameter[];
	requestBodyRef: string | undefined;
	requestBodyRequired: boolean;
	responses: Array<{ code: string; schemaRef: string | undefined; isArray: boolean; hasBody: boolean }>;
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;
type HttpMethod = (typeof HTTP_METHODS)[number];

interface OperationEntry {
	method: HttpMethod;
	path: string;
	pathItem: OpenApiPathItem;
	operation: OpenApiOperation;
}

/** All operations in the order of the document. */
export function listOperations(spec: OpenApiSpec): OperationEntry[] {
	return Object.entries(spec.paths ?? {}).flatMap(([path, declared]) => {
		const pathItem = resolveReference(spec, declared);
		return HTTP_METHODS.flatMap((method) => {
			const operation = pathItem[method];
			return operation ? [{ method, path, pathItem, operation }] : [];
		});
	});
}

/** The parameters of an operation. Those of the path item count unless the operation has its own. */
export function operationParameters(spec: OpenApiSpec, { pathItem, operation }: OperationEntry): OpenApiParameter[] {
	const parameters = [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])].map((parameter) =>
		resolveReference(spec, parameter)
	);
	return [...new Map(parameters.map((parameter) => [`${parameter.in} ${parameter.name}`, parameter])).values()];
}

/**
 * Derive a deterministic operationId from `{method, path}`.
 *
 * Algorithm:
 *   1. Split path on `/`, drop empty segments.
 *   2. If the first segment matches `v\d+`, keep it lowercase as a prefix.
 *   3. Append lowercase method.
 *   4. Append remaining segments in PascalCase (kebab/snake/dot split, braces stripped from path params).
 */
export function deriveOperationId(method: string, path: string): string {
	const segments = path.split("/").filter((s) => s.length > 0);

	let prefix = "";
	let remaining = segments;
	if (segments.length > 0 && /^v\d+$/.test(segments[0])) {
		prefix = segments[0].toLowerCase();
		remaining = segments.slice(1);
	}

	const pascalSegments = remaining.map(segmentToPascal).filter((s) => s.length > 0);
	const methodLower = method.toLowerCase();

	const result = prefix + methodLower + pascalSegments.join("");

	if (result.length === 0) {
		return `${methodLower}Root`;
	}
	if (/^\d/.test(result)) {
		return `_${result}`;
	}
	return result;
}

function segmentToPascal(segment: string): string {
	const bare = segment.replace(/^\{|\}$/g, "");
	const words = bare.split(/[-_.]+/).filter((w) => w.length > 0);
	return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
}

/**
 * Mutate the spec in place, assigning `operationId` to any operation missing one.
 * Returns the list of synthesized entries for logging.
 */
export function synthesizeOperationIds(
	spec: OpenApiSpec
): Array<{ method: string; path: string; operationId: string }> {
	const synthesized: Array<{ method: string; path: string; operationId: string }> = [];

	for (const { method, path, operation } of listOperations(spec)) {
		if (operation.operationId) continue;

		const operationId = deriveOperationId(method, path);
		operation.operationId = operationId;
		synthesized.push({ method: method.toUpperCase(), path, operationId });
	}

	return synthesized;
}

/**
 * Walk the spec and throw if any operationId is used by more than one operation.
 * Error message names both colliding endpoints.
 *
 * @param file the specification, for the error message
 */
export function assertNoOperationIdCollisions(spec: OpenApiSpec, file = "the specification"): void {
	const endpoints = new Map<string, string>();

	for (const { method, path, operation } of listOperations(spec)) {
		if (!operation.operationId) continue;

		const endpoint = `${method.toUpperCase()} ${path}`;
		const first = endpoints.get(operation.operationId);
		if (first !== undefined) {
			const reason = `Duplicate operationId '${operation.operationId}'`;
			throw nameConflictError(operation.operationId, file, first, endpoint, reason);
		}
		endpoints.set(operation.operationId, endpoint);
	}
}

/**
 * Extract all operations from an OpenAPI spec.
 */
export function extractOperations(spec: OpenApiSpec, logger: Logger): ParsedOperation[] {
	const operations: ParsedOperation[] = [];

	for (const entry of listOperations(spec)) {
		const { method, path, operation } = entry;
		if (!operation.operationId) {
			// Defensive guard: synthesizeOperationIds should run before this in the normal flow.
			logger.debug(`Skipping ${method.toUpperCase()} ${path} — no operationId`);
			continue;
		}

		const params = operationParameters(spec, entry);
		const requestBody = operation.requestBody && resolveReference(spec, operation.requestBody);

		operations.push({
			operationId: operation.operationId,
			method: method.toUpperCase(),
			path,
			queryParams: params.filter((p) => p.in === "query"),
			headerParams: params.filter((p) => p.in === "header"),
			pathParams: params.filter((p) => p.in === "path"),
			requestBodyRef: extractBodySchemaRef(requestBody),
			requestBodyRequired: requestBody?.required ?? false,
			responses: extractResponses(spec, operation.responses),
		});
	}

	return operations;
}

function extractBodySchemaRef(requestBody?: OpenApiRequestBody): string | undefined {
	if (!requestBody?.content) return undefined;
	const jsonContent = requestBody.content["application/json"];
	if (!jsonContent?.schema) return undefined;
	return resolveSchemaName(jsonContent.schema);
}

/** HTTP does not allow a body in these responses, even when the spec describes one. */
const BODYLESS_STATUS_CODES = new Set(["204", "205"]);

/** `404`, `4XX` or `default`. Other keys of the responses object are extensions. */
const STATUS_KEY = /^(?:[1-5](?:\d\d|XX)|default)$/i;

function extractResponses(spec: OpenApiSpec, responses: OpenApiOperation["responses"] = {}) {
	const statusCodes = Object.keys(responses).filter((code) => STATUS_KEY.test(code));

	return statusCodes.map((code) => {
		const response = resolveReference(spec, responses[code]);
		const jsonContent = response.content?.["application/json"];
		const schema = jsonContent?.schema;
		const isArray = schema?.type === "array";
		const schemaRef = schema
			? isArray && schema.items
				? resolveSchemaName(schema.items)
				: resolveSchemaName(schema)
			: undefined;
		const hasBody = Object.keys(response.content ?? {}).length > 0 && !BODYLESS_STATUS_CODES.has(code);
		return { code, schemaRef, isArray, hasBody };
	});
}

function resolveSchemaName(schema: SchemaRef): string | undefined {
	if (schema.$ref) {
		const parts = schema.$ref.split("/");
		return parts[parts.length - 1];
	}
	return undefined;
}

/**
 * Derive the service interface name from the spec title.
 */
export function deriveServiceName(spec: OpenApiSpec): string {
	const title = spec.info?.title ?? "";
	const words = title.replace(/[^a-zA-Z0-9\s]/g, "").split(/\s+/);
	return identifier(words.map(upperFirst).join("")) || "Api";
}

/**
 * The response whose schema is `{operationId}Response`; the others have the status in the name,
 * such as `{operationId}404Response`.
 */
export function primaryStatusCode(codes: string[]): string | undefined {
	const success = codes.filter((code) => code.startsWith("2"));
	return (
		success.find((code) => code === "200") ??
		success.find((code) => code.toUpperCase() === "2XX") ??
		success.find((code) => !BODYLESS_STATUS_CODES.has(code)) ??
		success[0]
	);
}

/** The part of a schema name that stands for the status. Orval writes it the same way. */
export function statusSuffix(code: string): string {
	return code === "default" ? "Default" : code.toUpperCase();
}

export interface OperationsMapResult {
	/** Header schema declarations (when header params not covered by Orval-named exports) */
	headerSchema: string;
	/**
	 * Unified `operations` artifact — each operation's `request` and `response`
	 * are `z.object(...)` instances satisfying `SyncSchemaInput`.
	 * Drives both runtime validation (`new HttpProtocol({ schema: operations })`)
	 * and TypeScript type derivation (`InferSyncService<typeof operations>`).
	 */
	operationsMap: string;
	/**
	 * One-line type alias deriving the service interface from `operations`:
	 *   `export type {Service} = InferSyncService<typeof operations>;`
	 */
	serviceInterface: string;
	/** Type helpers — Operations / OperationId aliases */
	typeHelpers: string;
}

/**
 * Number schema for the status codes that a key of the responses object stands for. A range and
 * `default` do not include codes that the operation describes on their own.
 */
function buildCodeSchema(code: string, codes: string[]): string {
	if (/^\d+$/.test(code)) return `z.literal(${code})`;

	const isRange = (key: string) => key.toUpperCase().endsWith("XX");
	const first = isRange(code) ? code.charAt(0) : "";
	const [min, max] = first ? [`${first}00`, `${first}99`] : ["100", "599"];
	const excluded = codes
		.filter((other) => other !== code && other !== "default" && other.startsWith(first))
		.map((other) => {
			const digit = other.charAt(0);
			return isRange(other) ? `(code < ${digit}00 || code > ${digit}99)` : `code !== ${other}`;
		});
	const schema = `z.number().int().min(${min}).max(${max})`;
	return excluded.length > 0 ? `${schema}.refine((code) => ${excluded.join(" && ")})` : schema;
}

/**
 * Build a single response variant `z.object({ code: ..., body: ... })`. The body is the schema that
 * Orval generated for this status.
 *
 * `z.never().optional()` for a response without content: rejects any value other than
 * undefined/missing. At runtime `parse({ code })` succeeds for `{code: 204}`; at design-time the
 * inferred `body?: undefined` lets consumers omit the field. A naked `z.never()` rejects undefined
 * too, breaking both modes.
 */
function buildResponseVariant(
	schemaPrefix: string,
	resp: ParsedOperation["responses"][number],
	codes: string[],
	orvalExportedNames: Set<string>
): string {
	const status = resp.code === primaryStatusCode(codes) ? "" : statusSuffix(resp.code);
	const responseName = `${schemaPrefix}${status}Response`;
	const itemName = `${responseName}Item`;

	let body = "z.never().optional()";
	if (resp.hasBody) {
		if (orvalExportedNames.has(responseName)) body = responseName;
		else if (resp.isArray && orvalExportedNames.has(itemName)) body = `z.array(${itemName})`;
	}
	return `z.object({ code: ${buildCodeSchema(resp.code, codes)}, body: ${body} })`;
}

/**
 * Build the `response` expression for an operation:
 *   - 0 responses → fallback `z.object({ code: z.literal(200), body: z.never() })`
 *   - 1 response  → plain `z.object(...)`
 *   - 2+ responses → `z.discriminatedUnion('code', [z.object(...), z.object(...)])`, or `z.union`
 *     when a range or `default` is among them, because these are no literals
 */
function buildResponseExpression(schemaPrefix: string, op: ParsedOperation, orvalExportedNames: Set<string>): string {
	if (op.responses.length === 0) {
		return "z.object({ code: z.literal(200), body: z.never().optional() })";
	}
	const codes = op.responses.map((response) => response.code);
	const variants = op.responses.map((r) => buildResponseVariant(schemaPrefix, r, codes, orvalExportedNames));
	if (variants.length === 1) return variants[0];

	const union = codes.every((code) => /^\d+$/.test(code)) ? "z.discriminatedUnion('code', [" : "z.union([";
	return `${union}\n      ${variants.join(",\n      ")},\n    ])`;
}

/**
 * Build the unified operations map and derived type alias from parsed operations
 * and Orval-generated schema names.
 *
 * The output is a single `operations` artifact:
 *
 * ```ts
 * export const operations = {
 *   v1getVersion: {
 *     request: z.object({
 *       method: z.literal('GET'),
 *       path: z.literal('/v1/version'),
 *       body: z.never(),                  // body-less ops → z.never()
 *     }),
 *     response: z.object({
 *       code: z.literal(200),
 *       body: v1getVersionResponse,
 *     }),
 *   },
 *   ...
 * };
 *
 * export type {Service} = InferSyncService<typeof operations>;
 * ```
 *
 * `typeof operations` satisfies `SyncSchemaInput` so it can be passed directly
 * as `new HttpProtocol({ schema: operations })`.
 *
 * @param schemaPrefixes what the names of the schemas of an operation start with, by operationId;
 *   the operationId itself when it is missing
 */
export function buildOperationsMap(
	spec: OpenApiSpec,
	operations: ParsedOperation[],
	orvalExportedNames: Set<string>,
	schemaPrefixes: Map<string, string> = new Map()
): OperationsMapResult {
	const serviceName = uniqueServiceName(deriveServiceName(spec), orvalExportedNames);

	const headerSchemaEntries: string[] = [];
	const opsEntries: string[] = [];

	for (const op of operations) {
		const schemaPrefix = schemaPrefixes.get(op.operationId) ?? op.operationId;

		// --- Header schemas ---
		const orvalHeaderName = `${schemaPrefix}Header`;
		const hasOrvalHeaders = orvalExportedNames.has(orvalHeaderName);

		// If Orval didn't generate headers but we have header params, generate our own
		let headerSchemaName: string | undefined;
		if (op.headerParams.length > 0) {
			if (hasOrvalHeaders) {
				headerSchemaName = orvalHeaderName;
			} else {
				headerSchemaName = `${schemaPrefix}HeaderSchema`;
				const fields = op.headerParams.map((p) => {
					const optional = !p.required ? ".optional()" : "";
					return `  ${propertyKey(p.name)}: z.string()${optional},`;
				});
				headerSchemaEntries.push(`export const ${headerSchemaName} = z.object({\n${fields.join("\n")}\n});`);
			}
		}

		// --- Unified request z.object fields ---
		// A request has a concrete path, so its schema cannot be the literal of the template. The HTTP
		// protocol finds the route of a hook in `value`, where a literal has it too.
		const hasPathParams = op.path.includes("{");
		const pathValue = quote(op.path);
		const reqFields: string[] = [
			`      method: z.literal(${quote(op.method)}),`,
			hasPathParams
				? `      path: Object.assign(z.string(), { value: ${pathValue} }),`
				: `      path: z.literal(${pathValue}),`,
		];

		// `z.never().optional()` for body-less requests: at runtime, parse({method, path})
		// succeeds without a body key; at design-time, the inferred `body?: undefined` lets
		// consumers omit the field. Both modes fail with a naked `z.never()` because it
		// rejects undefined and forces an uninhabited required property in the inferred type.
		const bodyName = `${schemaPrefix}Body`;
		reqFields.push(`      body: ${orvalExportedNames.has(bodyName) ? bodyName : "z.never().optional()"},`);

		const orvalQueryName = `${schemaPrefix}QueryParams`;
		if (orvalExportedNames.has(orvalQueryName)) {
			reqFields.push(`      query: ${orvalQueryName}.optional(),`);
		}

		if (headerSchemaName) {
			reqFields.push(`      headers: ${headerSchemaName}.optional(),`);
		}

		// --- Unified response: union by status code (or single z.object) ---
		// Emit ALL responses defined in the spec, not just the first 2xx, so the inferred
		// type for `response` is `{code:200; body:...} | {code:400; body:...} | ...`.
		const responseExpr = buildResponseExpression(schemaPrefix, op, orvalExportedNames);

		opsEntries.push(
			`  ${propertyKey(op.operationId)}: {\n    request: z.object({\n${reqFields.join("\n")}\n    }),\n    response: ${responseExpr},\n  }`
		);
	}

	const headerSchema =
		headerSchemaEntries.length > 0 ? `// ===== Header Schemas =====\n\n${headerSchemaEntries.join("\n\n")}` : "";

	const operationsMap = `// ===== Operations =====\n\n/**\n * Unified operations artifact — single source of truth for runtime validation\n * AND TypeScript types.\n *\n * Runtime validation:\n *   new HttpProtocol({ schema: operations })\n *\n * Explicit-generic typing:\n *   new HttpProtocol<typeof operations>()\n *\n * The \`value\` of a path with parameters is its route, for the hooks of a server.\n */\nexport const operations = {\n${opsEntries.join(",\n")},\n};`;

	// Inline mapped type — derives the service interface from `operations`: the messages as they are sent.
	// Self-contained: depends only on `zod` (already imported), no testurio import needed.
	const serviceInterface = `// ===== Service Type (derived) =====\n\nexport type ${serviceName} = {\n  [K in keyof typeof operations]: {\n    request: z.input<(typeof operations)[K]["request"]>;\n    response: z.input<(typeof operations)[K]["response"]>;\n  };\n};`;

	const typeHelpers = `// ===== Type Helpers =====\n\nexport type ${serviceName}Operations = typeof operations;\nexport type ${serviceName}OperationId = keyof ${serviceName};`;

	return { headerSchema, operationsMap, serviceInterface, typeHelpers };
}

/** The service type must not have the name of a type that Orval generated for a component. */
function uniqueServiceName(serviceName: string, orvalExportedNames: Set<string>): string {
	const names = [serviceName, `${serviceName}Operations`, `${serviceName}OperationId`];
	const isTaken = names.some((name) => orvalExportedNames.has(name));
	return isTaken ? uniqueServiceName(`${serviceName}Api`, orvalExportedNames) : serviceName;
}

/**
 * Extract schema variable names from Orval-generated code.
 */
export function extractOrvalSchemaNames(orvalOutput: string): Set<string> {
	const names = new Set<string>();
	const regex = /export const (\w+)\s*=/g;
	let match = regex.exec(orvalOutput);
	while (match) {
		names.add(match[1]);
		match = regex.exec(orvalOutput);
	}
	return names;
}
