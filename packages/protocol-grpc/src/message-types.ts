/**
 * What the .proto files say about messages, for checks before a message is sent. protobufjs itself sends
 * a value of a wrong type as the default of the field, and leaves unknown fields out.
 */

import type { MessageTypeDefinition, PackageDefinition } from "@grpc/proto-loader";
import * as protoLoader from "@grpc/proto-loader";
import { describeValue, isObject } from "testurio/internal";

/** The parts that are needed of the descriptors of Google, with their names in descriptor.proto as camel case */
interface FieldDescriptor {
	name: string;
	label: string;
	type: string;
	typeName?: string;
}
interface EnumDescriptor {
	name: string;
	value: Array<{ name: string }>;
}
interface MessageDescriptor {
	name: string;
	field: FieldDescriptor[];
	nestedType: MessageDescriptor[];
	enumType: EnumDescriptor[];
	oneofDecl: Array<{ name: string }>;
	options?: { mapEntry?: boolean };
}
interface FileDescriptor {
	package?: string;
	messageType: MessageDescriptor[];
	enumType: EnumDescriptor[];
	service: Array<{ name: string; method: Array<{ name: string; inputType: string; outputType: string }> }>;
}

export interface MessageType {
	/** With its package */
	name: string;
	fields: ReadonlyMap<string, FieldDescriptor>;
	/** Groups of fields of which one is set; the loader adds the name of that field under this name */
	oneofs: readonly string[];
	/** Names that the loader adds for `optional` fields */
	optionals: ReadonlySet<string>;
	/** Entry types of the map fields, by the type name of the field */
	maps: ReadonlyMap<string, MessageDescriptor>;
}

/** A field that cannot be sent as it is */
export interface InvalidField {
	/** For example `payload.items[0].price` */
	path: string;
	/** For example `a whole number (int32)` */
	expected: string;
	received: string;
}

export interface MessageFindings {
	invalid?: InvalidField;
	/** Paths of fields that are not in the .proto files */
	unknown: string[];
}

/** proto-loader can read its own descriptors, once per process */
let fileDescriptorType: MessageTypeDefinition<object, object> | undefined;

function readFile(bytes: Buffer): FileDescriptor {
	fileDescriptorType ??= protoLoader.loadSync("google/protobuf/descriptor.proto", {
		enums: String,
		arrays: true,
	})["google.protobuf.FileDescriptorProto"] as MessageTypeDefinition<object, object>;
	return fileDescriptorType.deserialize(bytes) as FileDescriptor;
}

/** The same for all definitions of a package */
function filesOf(definition: PackageDefinition): readonly Buffer[] {
	for (const entry of Object.values(definition)) {
		if (typeof entry.format === "string") return entry.fileDescriptorProtos as Buffer[];
		const [method] = Object.values(entry);
		if (method) return method.requestType.fileDescriptorProtos;
	}
	return [];
}

export class MessageTypes {
	private readonly messages = new Map<string, MessageType>();
	private readonly enums = new Map<string, ReadonlySet<string>>();
	/** Types of a method, by `/package.Service/Method` */
	private readonly methods = new Map<string, { request: string; response: string }>();

	constructor(definition: PackageDefinition) {
		for (const bytes of filesOf(definition)) this.add(readFile(bytes));
	}

	/** @param path - As in the definition of the method: `/package.Service/Method` */
	of(path: string, side: "request" | "response"): MessageType | undefined {
		return this.messages.get(this.methods.get(path)?.[side] ?? "");
	}

	private add({ package: scope = "", messageType, enumType, service }: FileDescriptor): void {
		for (const message of messageType) this.addMessage(scope, message);
		for (const type of enumType) this.addEnum(scope, type);
		for (const { name, method: methods } of service) {
			for (const { name: method, inputType, outputType } of methods) {
				const types = { request: withoutDot(inputType), response: withoutDot(outputType) };
				this.methods.set(`/${joined(scope, name)}/${method}`, types);
			}
		}
	}

	private addMessage(scope: string, message: MessageDescriptor): void {
		const name = joined(scope, message.name);
		const fields = new Map(message.field.map((field) => [field.name, field]));
		const groups = message.oneofDecl.map((group) => group.name);
		// The compiler makes a group of its own for each `optional` field
		const isOptional = (group: string) => group.startsWith("_") && fields.has(group.slice(1));
		const entries = message.nestedType.filter(({ options }) => options?.mapEntry);
		this.messages.set(name, {
			name,
			fields,
			oneofs: groups.filter((group) => !isOptional(group)),
			optionals: new Set(groups.filter(isOptional)),
			maps: new Map(entries.map((entry) => [entry.name, entry])),
		});
		for (const nested of message.nestedType) if (!nested.options?.mapEntry) this.addMessage(name, nested);
		for (const type of message.enumType) this.addEnum(name, type);
	}

	private addEnum(scope: string, { name, value }: EnumDescriptor): void {
		this.enums.set(joined(scope, name), new Set(value.map((entry) => entry.name)));
	}

	/** Names of types are relative to the message that uses them, or to one of its surroundings */
	private resolve<T>(types: ReadonlyMap<string, T>, name: string, scope: string): T | undefined {
		if (name.startsWith(".")) return types.get(withoutDot(name));
		for (let around = scope; around; around = around.slice(0, Math.max(0, around.lastIndexOf(".")))) {
			const type = types.get(`${around}.${name}`);
			if (type) return type;
		}
		return types.get(name);
	}

	/** Compare a value with its type. It stops at the first field that cannot be sent. */
	check(value: unknown, type: MessageType): MessageFindings {
		const unknown: string[] = [];
		const invalid = this.checkMessage(value, type, { path: "payload", around: [], unknown });
		return { invalid, unknown: unknown.map((path) => path.slice("payload.".length)) };
	}

	private checkMessage(value: unknown, type: MessageType, place: Place): InvalidField | undefined {
		const { path, around, unknown } = place;
		if (!isObject(value) || value instanceof Date || value instanceof Map || value instanceof Set) {
			return invalid(path, `an object (${type.name})`, value);
		}
		if (around.includes(value)) return { path, expected: "a value without cycles", received: "a cycle" };
		// The loader finds the type of its content by the URL
		if (type.name === "google.protobuf.Any" && "@type" in value) return undefined;

		const inner = { around: [...around, value], unknown };
		for (const [name, entry] of Object.entries(value)) {
			if (entry === undefined) continue;
			const field = type.fields.get(name);
			const at = `${path}.${name}`;
			if (field) {
				const wrong = this.checkField(entry, field, type, { ...inner, path: at });
				if (wrong) return wrong;
			} else if (!type.oneofs.includes(name) && !type.optionals.has(name)) {
				unknown.push(at);
			}
		}
		return undefined;
	}

	private checkField(
		value: unknown,
		field: FieldDescriptor,
		type: MessageType,
		place: Place
	): InvalidField | undefined {
		// The same as not set
		if (value === null) return undefined;
		if (field.label !== "LABEL_REPEATED") return this.checkValue(value, field, type.name, place);

		const entry = field.typeName === undefined ? undefined : type.maps.get(field.typeName);
		if (entry) return this.checkMap(value, entry, type.name, place);
		if (!Array.isArray(value)) return invalid(place.path, "a list", value);
		return first(value, (item, index) =>
			this.checkValue(item, field, type.name, { ...place, path: `${place.path}[${index}]` })
		);
	}

	private checkMap(value: unknown, entry: MessageDescriptor, scope: string, place: Place): InvalidField | undefined {
		if (!isObject(value) || value instanceof Map) return invalid(place.path, "an object (map)", value);
		const [key, content] = entry.field;
		const wants = MAP_KEYS[key.type] ?? (key.type.endsWith("64") ? WHOLE_64 : WHOLE);
		return first(Object.entries(value), ([name, item]) => {
			const path = `${place.path}[${JSON.stringify(name)}]`;
			if (!wants.test(name)) return invalid(path, `a key of the type ${typeName(key)}`, name);
			return this.checkValue(item, content, scope, { ...place, path });
		});
	}

	private checkValue(value: unknown, field: FieldDescriptor, scope: string, place: Place): InvalidField | undefined {
		const { type, typeName: name = "" } = field;
		if (type === "TYPE_MESSAGE" || type === "TYPE_GROUP") {
			const message = this.resolve(this.messages, name, scope);
			return message && this.checkMessage(value, message, place);
		}
		if (type === "TYPE_ENUM") {
			const names = this.resolve(this.enums, name, scope);
			if (!names || isWithin(value, 32) || (typeof value === "string" && names.has(value))) return undefined;
			return invalid(place.path, `one of ${[...names].slice(0, 10).join(", ")}`, value);
		}
		const rule = SCALARS[type];
		if (!rule || rule.accepts(value)) return undefined;
		return invalid(place.path, `${rule.expected} (${typeName(field)})`, value);
	}
}

interface Place {
	path: string;
	/** The objects that hold the value, to find a cycle */
	around: readonly unknown[];
	unknown: string[];
}

const WHOLE = /^-?\d+$/;
/** The loader delivers 64-bit keys as 8 characters, one for each byte */
const WHOLE_64 = /^(?:-?\d+|[\s\S]{8})$/;
const MAP_KEYS: Record<string, RegExp> = { TYPE_STRING: /^/, TYPE_BOOL: /^(?:true|false)$/ };

/** A whole number that fits. protobufjs cuts off what does not. */
function isWithin(value: unknown, bits: number, isUnsigned = false): boolean {
	const isText = typeof value === "string" && WHOLE.test(value);
	if (typeof value !== "bigint" && !isText && !Number.isInteger(value)) return false;
	// Only 64 bits need more than a number
	if (bits === 32 && typeof value !== "number") return false;
	const whole = BigInt(value as string | number | bigint);
	return (isUnsigned ? BigInt.asUintN(bits, whole) : BigInt.asIntN(bits, whole)) === whole;
}

/** The form of the package `long` */
function isLong(value: unknown): boolean {
	return isObject(value) && typeof value.low === "number" && typeof value.high === "number";
}

interface ScalarRule {
	expected: string;
	accepts: (value: unknown) => boolean;
}

const int32: ScalarRule = { expected: "a whole number", accepts: (value) => isWithin(value, 32) };
const uint32: ScalarRule = { ...int32, accepts: (value) => isWithin(value, 32, true) };
const int64: ScalarRule = {
	expected: "a whole number, a BigInt or their text",
	accepts: (value) => isWithin(value, 64) || isLong(value),
};
const uint64: ScalarRule = { ...int64, accepts: (value) => isWithin(value, 64, true) || isLong(value) };
const float: ScalarRule = { expected: "a number", accepts: (value) => typeof value === "number" };

const SCALARS: Record<string, ScalarRule> = {
	TYPE_INT32: int32,
	TYPE_SINT32: int32,
	TYPE_SFIXED32: int32,
	TYPE_UINT32: uint32,
	TYPE_FIXED32: uint32,
	TYPE_INT64: int64,
	TYPE_SINT64: int64,
	TYPE_SFIXED64: int64,
	TYPE_UINT64: uint64,
	TYPE_FIXED64: uint64,
	TYPE_DOUBLE: float,
	TYPE_FLOAT: float,
	TYPE_BOOL: { expected: "true or false", accepts: (value) => typeof value === "boolean" },
	TYPE_STRING: { expected: "a text", accepts: (value) => typeof value === "string" },
	TYPE_BYTES: {
		expected: "a Buffer or base64 text",
		accepts: (value) =>
			value instanceof Uint8Array ||
			(typeof value === "string" && /^[\w+/-]*={0,2}$/.test(value)) ||
			(Array.isArray(value) && value.every((byte) => isWithin(byte, 8, true))),
	},
};

function typeName({ type }: FieldDescriptor): string {
	return type.replace("TYPE_", "").toLowerCase();
}

/** With the name of the field, so that a secret is not shown */
function invalid(path: string, expected: string, value: unknown): InvalidField {
	const name = /(\w+)(?:\[[^\]]*\])*$/.exec(path)?.[1] ?? path;
	const received = typeof value === "object" && value !== null ? value : { [name]: value };
	return { path, expected, received: describeValue(received) };
}

function first<T, R>(items: readonly T[], find: (item: T, index: number) => R | undefined): R | undefined {
	for (const [index, item] of items.entries()) {
		const found = find(item, index);
		if (found !== undefined) return found;
	}
	return undefined;
}

const joined = (scope: string, name: string) => (scope ? `${scope}.${name}` : name);
const withoutDot = (name: string) => name.replace(/^\./, "");
