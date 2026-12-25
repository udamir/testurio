import { commentText, propertyKey, quote } from "../../utils/code.js";
import { GrpcNames, isUnary, type StreamDirection } from "./names.js";
import type { ParsedEnum, ParsedField, ParsedMessage, ParsedMethod, ParsedService } from "./proto-parser.js";

/**
 * Map proto scalar type to Zod schema string. The types are what `@grpc/proto-loader` delivers with
 * the options of the gRPC protocols: 64-bit integers are strings, bytes are a Buffer.
 */
function scalarToZod(type: string): string {
	switch (type) {
		case "double":
		case "float":
			return "z.number()";
		case "int32":
		case "sint32":
		case "sfixed32":
			return "z.number().int()";
		case "uint32":
		case "fixed32":
			return "z.number().int().nonnegative()";
		case "int64":
		case "sint64":
		case "sfixed64":
		case "uint64":
		case "fixed64":
			return "z.string()";
		case "bool":
			return "z.boolean()";
		case "string":
			return "z.string()";
		case "bytes":
			return "z.instanceof(Buffer)";
		default:
			return "z.unknown()";
	}
}

/** What the functions below need to turn a type of a field into a schema */
interface EmitContext {
	names: GrpcNames;
	messages: Map<string, ParsedMessage>;
	enums: Map<string, ParsedEnum>;
	/** Messages whose constant is declared already. The others are referenced in a getter. */
	declared: Set<string>;
}

export interface EmitResult {
	/** Enum schema code lines */
	enums: string;
	/** Message Zod schema code lines */
	schema: string;
	/** Metadata schema code lines */
	metadataSchema: string;
	/** Streaming envelope+variant schema code lines */
	streamSchema: string;
	/** Protocol schema bridge code */
	protocolSchema: string;
	/** Testurio service interface */
	serviceInterface: string;
	/** Type helpers */
	typeHelpers: string;
}

/**
 * Emit all Zod schemas, service interfaces, and helpers for a set of services.
 */
export function emitGrpcSchema(
	services: ParsedService[],
	messages: Map<string, ParsedMessage>,
	enums: Map<string, ParsedEnum>,
	protoSource: string
): EmitResult {
	const names = new GrpcNames(services, messages, enums, protoSource);
	const context: EmitContext = { names, messages, enums, declared: new Set() };
	const protoPath = commentText(quote(protoSource));
	const schemaLines: string[] = [];
	const enumLines: string[] = [];

	// Emit enums
	for (const { fullName, values } of enums.values()) {
		const schemaName = names.schema(fullName);
		enumLines.push(`export const ${schemaName} = z.enum([${values.map(quote).join(", ")}]);`);
		enumLines.push(`export type ${names.enumType(fullName)} = z.infer<typeof ${schemaName}>;`);
		enumLines.push("");
	}

	// Emit message schemas in dependency order
	for (const msg of resolveDependencyOrder(messages)) {
		schemaLines.push(`export const ${names.schema(msg.fullName)} = ${emitMessageSchema(msg, context)};`);
		schemaLines.push("");
		context.declared.add(msg.fullName);
	}

	// Emit metadata schemas
	const metadataLines: string[] = [];
	for (const svc of services) {
		for (const method of svc.methods) {
			if (method.requiredHeaders.length > 0) {
				const schemaName = names.metadataSchema(svc, method);
				const fields = method.requiredHeaders.map((h) => `  ${quote(h)}: z.string(),`).join("\n");
				metadataLines.push(`export const ${schemaName} = z.object({\n${fields}\n});`);
				metadataLines.push("");
			}
		}
	}

	// Emit streaming envelope+variant schemas
	const streamLines: string[] = [];
	const variants = new StreamVariants(context, streamLines);
	const streamEntries = new Map<ParsedMethod, StreamEntries>();

	for (const svc of services) {
		for (const method of svc.methods) {
			if (isUnary(method)) continue;
			streamEntries.set(method, {
				client: method.requestStreaming ? variants.entriesOf(method.requestType, "Client") : [],
				server: method.responseStreaming ? variants.entriesOf(method.responseType, "Server") : [],
			});
		}
	}

	// Emit service interfaces
	const interfaceLines: string[] = [];
	const typeHelperLines: string[] = [];

	for (const svc of services) {
		const unaryMethods = svc.methods.filter(isUnary);
		const streamMethods = svc.methods.filter((m) => !isUnary(m));

		// Unary service interface
		if (unaryMethods.length > 0) {
			const { schema: unarySchemaRef, type: unaryType, methodType } = names.service(svc, "unary");
			const entries: string[] = [];
			for (const method of unaryMethods) {
				const reqSchema = names.schema(method.requestType);
				const resSchema = names.schema(method.responseType);
				const metadataSchema = method.requiredHeaders.length > 0 ? names.metadataSchema(svc, method) : undefined;

				let entry = `  ${propertyKey(method.name)}: {\n    request: { payload: z.infer<typeof ${reqSchema}> };\n    response: { payload: z.infer<typeof ${resSchema}> };`;
				if (metadataSchema) {
					entry += `\n    metadata: z.infer<typeof ${metadataSchema}>;`;
				}
				entry += "\n  };";
				entries.push(entry);
			}

			interfaceLines.push(`/**`);
			interfaceLines.push(` * Schema-first (recommended, requires runtime validation support):`);
			interfaceLines.push(` *   new GrpcUnaryProtocol({ protoPath: ${protoPath}, schema: ${unarySchemaRef} })`);
			interfaceLines.push(` *`);
			interfaceLines.push(` * Current usage (explicit generic, no runtime validation):`);
			interfaceLines.push(
				` *   new GrpcUnaryProtocol<${unaryType}>({ protoPath: ${protoPath}, serviceName: '${svc.fullName}' })`
			);
			if (unaryMethods.some((m) => m.requiredHeaders.length > 0)) {
				interfaceLines.push(` *`);
				interfaceLines.push(` * Note: The \`metadata\` field is safely ignored by GrpcUnaryOperations<T>`);
				interfaceLines.push(` * and provides type hints for runtime metadata usage.`);
			}
			interfaceLines.push(` */`);
			interfaceLines.push(`export interface ${unaryType} {`);
			interfaceLines.push(entries.join("\n"));
			interfaceLines.push("}");
			interfaceLines.push("");

			typeHelperLines.push(`export type ${methodType} = keyof ${unaryType};`);
		}

		// Stream service interface
		if (streamMethods.length > 0) {
			const { schema: streamSchemaRef, type: streamSvcName, methodType } = names.service(svc, "streams");

			const entries: string[] = [];
			for (const method of streamMethods) {
				const data = streamEntries.get(method);
				if (!data) continue;

				const clientFields = data.client
					.map((e) => `      ${propertyKey(e.key)}: z.infer<typeof ${e.schemaName}>;`)
					.join("\n");
				const serverFields = data.server
					.map((e) => `      ${propertyKey(e.key)}: z.infer<typeof ${e.schemaName}>;`)
					.join("\n");

				entries.push(`  ${propertyKey(method.name)}: {`);
				if (clientFields) {
					entries.push(`    clientMessages: {\n${clientFields}\n    };`);
				}
				if (serverFields) {
					entries.push(`    serverMessages: {\n${serverFields}\n    };`);
				}
				entries.push(`  };`);
			}

			interfaceLines.push(`/**`);
			interfaceLines.push(` * Schema-first (recommended, requires runtime validation support):`);
			interfaceLines.push(` *   new GrpcStreamProtocol({`);
			interfaceLines.push(` *     protoPath: ${protoPath},`);
			interfaceLines.push(` *     schema: ${streamSchemaRef}.MethodName,`);
			interfaceLines.push(` *     serviceName: '${svc.fullName}',`);
			interfaceLines.push(` *     methodName: 'MethodName',`);
			interfaceLines.push(` *   })`);
			interfaceLines.push(` *`);
			interfaceLines.push(` * Current usage (explicit generic, no runtime validation):`);
			interfaceLines.push(` *   new GrpcStreamProtocol<${streamSvcName}['MethodName']>({`);
			interfaceLines.push(` *     protoPath: ${protoPath},`);
			interfaceLines.push(` *     serviceName: '${svc.fullName}',`);
			interfaceLines.push(` *     methodName: 'MethodName',`);
			interfaceLines.push(` *   })`);
			interfaceLines.push(` */`);
			interfaceLines.push(`export interface ${streamSvcName} {`);
			interfaceLines.push(entries.join("\n"));
			interfaceLines.push("}");
			interfaceLines.push("");

			typeHelperLines.push(`export type ${methodType} = keyof ${streamSvcName};`);
		}
	}

	// Emit protocol schema bridge
	const protocolSchemaLines: string[] = [];

	for (const svc of services) {
		const unaryMethods = svc.methods.filter(isUnary);
		const streamMethods = svc.methods.filter((m) => !isUnary(m));

		// Unary protocol schema
		// TODO(task-3): add 'satisfies SyncSchemaInput' and import from 'testurio'
		if (unaryMethods.length > 0) {
			const { schema: unarySchemaName, type: unaryType } = names.service(svc, "unary");
			const unaryEntries: string[] = [];

			for (const method of unaryMethods) {
				const reqSchema = names.schema(method.requestType);
				const metaSchemaName = method.requiredHeaders.length > 0 ? names.metadataSchema(svc, method) : undefined;

				const reqFields: string[] = [`      payload: ${reqSchema},`];
				if (metaSchemaName) {
					reqFields.push(`      metadata: ${metaSchemaName}.optional(),`);
				}

				const resSchema = names.schema(method.responseType);

				unaryEntries.push(
					`  ${propertyKey(method.name)}: {\n    request: z.object({\n${reqFields.join("\n")}\n    }),\n    response: z.object({\n      payload: ${resSchema},\n    }),\n  }`
				);
			}

			protocolSchemaLines.push(`/**`);
			protocolSchemaLines.push(` * Protocol schema bridge for schema-first usage.`);
			protocolSchemaLines.push(` *`);
			protocolSchemaLines.push(` * Schema-first (recommended, requires runtime validation support):`);
			protocolSchemaLines.push(` *   new GrpcUnaryProtocol({ protoPath: ${protoPath}, schema: ${unarySchemaName} })`);
			protocolSchemaLines.push(` *`);
			protocolSchemaLines.push(` * Current usage (explicit generic, no runtime validation):`);
			protocolSchemaLines.push(
				` *   new GrpcUnaryProtocol<${unaryType}>({ protoPath: ${protoPath}, serviceName: '${svc.fullName}' })`
			);
			protocolSchemaLines.push(` */`);
			protocolSchemaLines.push(`export const ${unarySchemaName} = {\n${unaryEntries.join(",\n")},\n};`);
			protocolSchemaLines.push("");
		}

		// Streaming protocol schema
		// TODO(task-3): add 'satisfies AsyncSchemaInput' and import from 'testurio'
		if (streamMethods.length > 0) {
			const { schema: streamSchemaName, type: streamSvcTypeName } = names.service(svc, "streams");

			const methodEntries: string[] = [];

			for (const method of streamMethods) {
				const data = streamEntries.get(method);
				if (!data) continue;

				const methodParts: string[] = [];

				if (data.client.length > 0) {
					const clientFields = data.client.map((e) => `      ${propertyKey(e.key)}: ${e.schemaName},`).join("\n");
					methodParts.push(`    clientMessages: {\n${clientFields}\n    },`);
				}

				if (data.server.length > 0) {
					const serverFields = data.server.map((e) => `      ${propertyKey(e.key)}: ${e.schemaName},`).join("\n");
					methodParts.push(`    serverMessages: {\n${serverFields}\n    },`);
				}

				methodEntries.push(`  ${propertyKey(method.name)}: {\n${methodParts.join("\n")}\n  }`);
			}

			protocolSchemaLines.push(`/**`);
			protocolSchemaLines.push(` * Protocol schema bridge for schema-first usage.`);
			protocolSchemaLines.push(` *`);
			protocolSchemaLines.push(` * Schema-first (recommended, requires runtime validation support):`);
			protocolSchemaLines.push(` *   new GrpcStreamProtocol({`);
			protocolSchemaLines.push(` *     protoPath: ${protoPath},`);
			protocolSchemaLines.push(` *     schema: ${streamSchemaName}.MethodName,`);
			protocolSchemaLines.push(` *     serviceName: '${svc.fullName}',`);
			protocolSchemaLines.push(` *     methodName: 'MethodName',`);
			protocolSchemaLines.push(` *   })`);
			protocolSchemaLines.push(` *`);
			protocolSchemaLines.push(` * Current usage (explicit generic, no runtime validation):`);
			protocolSchemaLines.push(` *   new GrpcStreamProtocol<${streamSvcTypeName}['MethodName']>({`);
			protocolSchemaLines.push(` *     protoPath: ${protoPath},`);
			protocolSchemaLines.push(` *     serviceName: '${svc.fullName}',`);
			protocolSchemaLines.push(` *     methodName: 'MethodName',`);
			protocolSchemaLines.push(` *   })`);
			protocolSchemaLines.push(` */`);
			protocolSchemaLines.push(`export const ${streamSchemaName} = {\n${methodEntries.join(",\n")},\n};`);
			protocolSchemaLines.push("");
		}
	}

	return {
		enums: enumLines.join("\n"),
		schema: schemaLines.join("\n"),
		metadataSchema: metadataLines.join("\n"),
		streamSchema: streamLines.join("\n"),
		protocolSchema: protocolSchemaLines.join("\n"),
		serviceInterface: interfaceLines.join("\n"),
		typeHelpers: typeHelperLines.join("\n"),
	};
}

interface FieldSchema {
	/** Zod schema code */
	code: string;
	/** Its type, for a getter that refers to a message of a cycle */
	type: string;
}

/**
 * Emit Zod schema for a message type. The fields of a oneof are optional: the runtime delivers only
 * the one that is set.
 */
function emitMessageSchema(msg: ParsedMessage, context: EmitContext): string {
	const oneofFields = new Set(msg.oneofs.flatMap((oneof) => oneof.fields));
	const regular = msg.fields.filter((field) => !oneofFields.has(field.name));
	const fields = [
		...regular.map((field) => emitField(field, fieldToZod(field, context), context)),
		...msg.fields
			.filter((field) => oneofFields.has(field.name))
			.map((field) => emitField(field, optional(valueToZod(field, context)), context)),
	];
	return `z.object({\n${fields.join("\n")}\n})`;
}

function emitField(field: ParsedField, { code, type }: FieldSchema, { messages, declared }: EmitContext): string {
	const key = propertyKey(field.name);
	const isForwardReference = messages.has(field.type) && !declared.has(field.type);
	// Zod reads a getter when the schema is used, and TypeScript needs the type to follow a cycle
	return isForwardReference ? `  get ${key}(): ${type} {\n    return ${code};\n  },` : `  ${key}: ${code},`;
}

function optional({ code, type }: FieldSchema): FieldSchema {
	return { code: `${code}.optional()`, type: `z.ZodOptional<${type}>` };
}

function fieldToZod(field: ParsedField, context: EmitContext): FieldSchema {
	const value = valueToZod(field, context);
	if (field.optional) return optional(value);

	const isMessage = context.messages.has(field.type) && !field.map && !field.repeated && field.rule !== "required";
	// A message that is not set can be left out when it is sent and arrives as null
	return isMessage ? { code: `${value.code}.nullish()`, type: `z.ZodOptional<z.ZodNullable<${value.type}>>` } : value;
}

function valueToZod(field: ParsedField, context: EmitContext): FieldSchema {
	const { code, type } = typeRefToZod(field.type, context);
	// The keys of an object are strings, whatever the key type of the map is
	if (field.map) return { code: `z.record(z.string(), ${code})`, type: `z.ZodRecord<z.ZodString, ${type}>` };
	if (field.repeated) return { code: `z.array(${code})`, type: `z.ZodArray<${type}>` };
	return { code, type };
}

function typeRefToZod(type: string, { names, messages, enums }: EmitContext): FieldSchema {
	const code = messages.has(type) || enums.has(type) ? names.schema(type) : scalarToZod(type);
	return { code, type: `typeof ${code}` };
}

interface StreamEntry {
	/** Message type of the protocol */
	key: string;
	schemaName: string;
}

interface StreamEntries {
	client: StreamEntry[];
	server: StreamEntry[];
}

/**
 * Emits envelope+variant schemas of stream messages. Methods with the same message share them.
 */
class StreamVariants {
	private readonly entries = new Map<string, StreamEntry[]>();

	constructor(
		private readonly context: EmitContext,
		private readonly lines: string[]
	) {}

	entriesOf(messageType: string, direction: StreamDirection): StreamEntry[] {
		const msg = this.context.messages.get(messageType);
		if (!msg) return [];

		const key = `${direction} ${messageType}`;
		const entries = this.entries.get(key) ?? this.emit(msg, direction);
		this.entries.set(key, entries);
		return entries;
	}

	private emit(msg: ParsedMessage, direction: StreamDirection): StreamEntry[] {
		const { context } = this;
		if (msg.oneofs.length === 0) {
			// No oneof — single message type, use message type name as key
			return [{ key: msg.name, schemaName: context.names.schema(msg.fullName) }];
		}

		const oneofFields = new Set(msg.oneofs.flatMap((oneof) => oneof.fields));
		const envelope = msg.fields
			.filter((field) => !oneofFields.has(field.name))
			.map((field) => emitField(field, fieldToZod(field, context), context));

		// For each oneof variant, generate envelope + variant schema
		return msg.fields
			.filter((field) => oneofFields.has(field.name))
			.map((field) => {
				const schemaName = context.names.variantSchema(msg, field, direction);
				const fields = [...envelope, emitField(field, valueToZod(field, context), context)];
				this.lines.push(`export const ${schemaName} = z.object({\n${fields.join("\n")}\n});`);
				this.lines.push("");
				return { key: field.name, schemaName };
			});
	}
}

/**
 * Resolve dependency order for messages (topological sort).
 */
function resolveDependencyOrder(messages: Map<string, ParsedMessage>): ParsedMessage[] {
	const order = new Set<ParsedMessage>();
	const visited = new Set<ParsedMessage>();

	function visit(msg: ParsedMessage | undefined): void {
		if (!msg || visited.has(msg)) return;
		visited.add(msg);
		for (const field of msg.fields) visit(messages.get(field.type));
		order.add(msg);
	}

	for (const msg of messages.values()) visit(msg);
	return [...order];
}
