import { existsSync } from "node:fs";
import path from "node:path";
import protobuf from "protobufjs";
import { type CliError, errorText, parseError } from "../../errors.js";

export interface ParsedService {
	name: string;
	fullName: string;
	methods: ParsedMethod[];
}

export interface ParsedMethod {
	name: string;
	requestType: string;
	responseType: string;
	requestStreaming: boolean;
	responseStreaming: boolean;
	requiredHeaders: string[];
}

export interface ParsedMessage {
	name: string;
	fullName: string;
	fields: ParsedField[];
	oneofs: ParsedOneof[];
	nested: ParsedMessage[];
}

export interface ParsedField {
	name: string;
	type: string;
	repeated: boolean;
	map: boolean;
	mapKeyType?: string;
	optional: boolean;
	rule?: string;
}

export interface ParsedOneof {
	name: string;
	fields: string[];
}

export interface ParsedEnum {
	name: string;
	fullName: string;
	values: string[];
}

export interface ParseResult {
	services: ParsedService[];
	messages: Map<string, ParsedMessage>;
	enums: Map<string, ParsedEnum>;
}

/**
 * Parse .proto file(s) and extract services, messages, and enums.
 */
export async function parseProtoFile(
	protoPath: string | string[],
	optionName: string = "required_headers",
	includeDirs?: string[]
): Promise<ParseResult> {
	const root = new protobuf.Root();
	const paths = Array.isArray(protoPath) ? protoPath : [protoPath];

	const resolvedIncludeDirs = includeDirs ?? autoDetectIncludeDirs(paths);

	/** Imports that no include directory has, by the path that is tried last */
	const missingImports = new Map<string, { origin: string; target: string }>();

	root.resolvePath = (origin: string, target: string) => {
		for (const dir of resolvedIncludeDirs) {
			const resolved = path.resolve(dir, target);
			if (existsSync(resolved)) return resolved;
		}
		const resolved = path.resolve(path.dirname(origin), target);
		if (!existsSync(resolved)) missingImports.set(resolved, { origin, target });
		return resolved;
	};

	try {
		// keepCase: true to preserve proto field names (snake_case)
		// Not load(): it throws a type that cannot be resolved in a callback, where nothing catches it
		root.loadSync(paths, { keepCase: true });
		root.resolveAll();
	} catch (error) {
		throw toCliError(error, paths[0], missingImports);
	}

	const services = extractServices(root, optionName);
	const messages = new Map<string, ParsedMessage>();
	const enums = new Map<string, ParsedEnum>();

	// Extract all messages and enums referenced by services
	for (const type of referencedTypes(root)) collectType(type, messages, enums);

	return { services, messages, enums };
}

function toCliError(
	error: unknown,
	file: string,
	missingImports: Map<string, { origin: string; target: string }>
): CliError {
	const language = "Protobuf";
	const missingPath = error instanceof Error && "path" in error ? String(error.path) : "";
	const missing = missingImports.get(missingPath);
	if (missing) {
		return parseError({ language, file: missing.origin || file }, `Cannot find the import "${missing.target}"`, error);
	}
	// protobufjs ends the message of a syntax error with "(file, line 3)"
	const position = /^(.*) \((.+), line (\d+)\)$/s.exec(errorText(error));
	if (position) return parseError({ language, file: position[2], line: Number(position[3]) }, position[1], error);
	return parseError({ language, file }, errorText(error), error);
}

function fullNameOf(object: protobuf.ReflectionObject): string {
	return object.fullName.replace(/^\./, "");
}

function extractServices(root: protobuf.Root, optionName: string): ParsedService[] {
	const services: ParsedService[] = [];

	function walk(ns: protobuf.NamespaceBase) {
		if (ns instanceof protobuf.Service) {
			const methods: ParsedMethod[] = [];

			for (const method of Object.values(ns.methods)) {
				// After resolveAll(), resolved types are available
				const reqFullName = method.resolvedRequestType ? fullNameOf(method.resolvedRequestType) : method.requestType;
				const resFullName = method.resolvedResponseType ? fullNameOf(method.resolvedResponseType) : method.responseType;

				const requiredHeaders = extractMethodOptions(method, optionName);
				methods.push({
					name: method.name,
					requestType: reqFullName,
					responseType: resFullName,
					requestStreaming: method.requestStream ?? false,
					responseStreaming: method.responseStream ?? false,
					requiredHeaders,
				});
			}

			services.push({
				name: ns.name,
				fullName: fullNameOf(ns),
				methods,
			});
		}

		if (ns.nested) {
			for (const child of Object.values(ns.nested)) {
				if (child instanceof protobuf.Namespace) {
					walk(child);
				}
			}
		}
	}

	walk(root);
	return services;
}

/**
 * Extract custom method options (e.g., required_headers/required_metadata).
 */
function extractMethodOptions(method: protobuf.Method, optionName: string): string[] {
	const headers: string[] = [];
	const key = `(${optionName})`;

	if (method.parsedOptions) {
		for (const opt of method.parsedOptions) {
			const val = opt[key];
			if (typeof val === "string") {
				headers.push(val);
			}
		}
	}

	return [...new Set(headers)];
}

/** The request and response types of all services. */
function referencedTypes(namespace: protobuf.NamespaceBase): protobuf.Type[] {
	const own =
		namespace instanceof protobuf.Service
			? Object.values(namespace.methods).flatMap((method) => [method.resolvedRequestType, method.resolvedResponseType])
			: [];
	const nested = (namespace.nestedArray ?? []).flatMap((child) =>
		child instanceof protobuf.Namespace ? referencedTypes(child) : []
	);
	return [...own.filter((type) => type !== null), ...nested];
}

/** Adds a type, the types of its fields and its nested messages. */
function collectType(
	type: protobuf.Type | protobuf.Enum,
	messages: Map<string, ParsedMessage>,
	enums: Map<string, ParsedEnum>
): void {
	const fullName = fullNameOf(type);
	if (type instanceof protobuf.Enum) {
		enums.set(fullName, { name: type.name, fullName, values: Object.keys(type.values) });
		return;
	}
	if (messages.has(fullName)) return;

	messages.set(fullName, parseMessage(type));
	for (const field of type.fieldsArray) {
		if (field.resolvedType) collectType(field.resolvedType, messages, enums);
	}
	for (const nested of type.nestedArray) {
		if (nested instanceof protobuf.Type) collectType(nested, messages, enums);
	}
}

function parseMessage(type: protobuf.Type): ParsedMessage {
	const fields: ParsedField[] = [];
	const oneofNames = new Map<string, string[]>();

	// Collect oneof field names (with keepCase, field.name preserves proto names)
	if (type.oneofs) {
		for (const [oneofName, oneof] of Object.entries(type.oneofs)) {
			oneofNames.set(
				oneofName,
				oneof.fieldsArray.map((f) => f.name)
			);
		}
	}

	// Determine which oneofs are synthetic (created by proto3 optional keyword).
	// Proto3 optional creates single-field oneofs with underscore-prefixed names.
	const syntheticOneofFields = new Set<string>();
	const realOneofFields = new Set<string>();

	for (const [oneofName, fieldNames] of oneofNames) {
		const isSynthetic = fieldNames.length === 1 && oneofName.startsWith("_");
		if (isSynthetic) {
			syntheticOneofFields.add(fieldNames[0]);
		} else {
			for (const name of fieldNames) {
				realOneofFields.add(name);
			}
		}
	}

	for (const field of type.fieldsArray) {
		const fullType = field.resolvedType ? fullNameOf(field.resolvedType) : field.type;

		// Fields in synthetic oneofs (proto3 optional keyword) → mark as optional
		// Fields in real oneofs → not optional (handled by oneof union)
		const isExplicitOptional = syntheticOneofFields.has(field.name);

		fields.push({
			name: field.name,
			type: fullType,
			repeated: field.repeated,
			map: field.map,
			mapKeyType: field instanceof protobuf.MapField ? field.keyType : undefined,
			optional: realOneofFields.has(field.name) ? false : isExplicitOptional,
			rule: field.rule ?? undefined,
		});
	}

	const oneofs: ParsedOneof[] = [];
	for (const [name, fieldNames] of oneofNames) {
		// Exclude synthetic oneofs created by proto3 optional keyword
		if (fieldNames.length === 1 && name.startsWith("_")) {
			continue;
		}
		oneofs.push({ name, fields: fieldNames });
	}

	const nested: ParsedMessage[] = [];
	if (type.nested) {
		for (const child of Object.values(type.nested)) {
			if (child instanceof protobuf.Type) {
				nested.push(parseMessage(child));
			}
		}
	}

	return {
		name: type.name,
		fullName: fullNameOf(type),
		fields,
		oneofs,
		nested,
	};
}

/**
 * Auto-detect include directories by looking at proto file parent dirs
 * and well-known proto locations in node_modules.
 */
function autoDetectIncludeDirs(protoPaths: string[]): string[] {
	const dirs = new Set<string>();

	// Add each proto file's parent directory
	for (const p of protoPaths) {
		dirs.add(path.dirname(path.resolve(p)));
	}

	// Search for well-known proto locations in node_modules
	const wellKnownLocations = [
		"node_modules/@grpc/proto-loader",
		"node_modules/protobufjs",
		"node_modules/google-proto-files",
	];

	for (const loc of wellKnownLocations) {
		for (const p of protoPaths) {
			let dir = path.dirname(path.resolve(p));
			while (dir !== path.parse(dir).root) {
				const candidate = path.join(dir, loc);
				if (existsSync(candidate)) {
					dirs.add(candidate);
					break;
				}
				dir = path.dirname(dir);
			}
		}
	}

	return Array.from(dirs);
}
