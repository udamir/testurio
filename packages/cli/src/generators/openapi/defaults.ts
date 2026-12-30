import { getValueByPath, parsePointer } from "api-ref-bundler";
import { isObject } from "testurio/internal";
import type { OpenApiSpec } from "./operations-map.js";
import { visitNodes } from "./patterns.js";

/** Keywords with other forms or parts of the same value */
const PARTS = ["allOf", "oneOf", "anyOf"];

function partsOf(schema: object): unknown[] {
	return PARTS.flatMap((keyword) => {
		const parts: unknown = Reflect.get(schema, keyword);
		return Array.isArray(parts) ? parts : [];
	});
}

function targetOf(spec: OpenApiSpec, schema: object): unknown {
	if (!("$ref" in schema) || typeof schema.$ref !== "string") return undefined;
	return getValueByPath(spec, parsePointer(schema.$ref.slice(schema.$ref.indexOf("#") + 1)));
}

/** Has the schema a default, itself, in a part of it or where its reference leads? */
function hasDefault(spec: OpenApiSpec, schema: unknown, seen = new Set<object>()): boolean {
	if (!isObject(schema) || seen.has(schema)) return false;
	seen.add(schema);
	return (
		"default" in schema || [targetOf(spec, schema), ...partsOf(schema)].some((part) => hasDefault(spec, part, seen))
	);
}

/** The fields that a schema requires, also in its parts */
function requiredOf(spec: OpenApiSpec, schema: unknown, seen = new Set<object>()): string[] {
	if (!isObject(schema) || seen.has(schema)) return [];
	seen.add(schema);
	const own = Array.isArray(schema.required) ? schema.required : [];
	const parts = Array.isArray(schema.allOf) ? schema.allOf : [];
	return [...own, ...[targetOf(spec, schema), ...parts].flatMap((part) => requiredOf(spec, part, seen))];
}

/**
 * Takes the default out of everything that is always there: required fields and parameters, the items of a list and the
 * values of a map. Orval would write `.default()`, and the schema would accept a message without a required field.
 */
export function dropDefaultsOfRequired(spec: OpenApiSpec): void {
	/** By reference, and the fields that others require: the reference to the same schema without the defaults */
	const copies = new Map<string, string>();

	const copyOf = (ref: string, key: string, change: (copy: Record<string, unknown>) => void): string => {
		const known = copies.get(key);
		if (known) return known;
		const target = targetOf(spec, { $ref: ref });
		if (!isObject(target)) return ref;
		const copy = structuredClone(target);
		const schemas = isObject(spec.components?.schemas) ? spec.components.schemas : {};
		const name = freeName(`${ref.slice(ref.lastIndexOf("/") + 1)}Required`, schemas);
		spec.components = { ...spec.components, schemas: { ...schemas, [name]: copy } };
		const reference = `#/components/schemas/${name}`;
		copies.set(key, reference);
		change(copy);
		visitNodes(copy, visit);
		return reference;
	};

	const drop = (schema: unknown): void => {
		if (!isObject(schema) || !hasDefault(spec, schema)) return;
		delete schema.default;
		if (typeof schema.$ref === "string" && hasDefault(spec, targetOf(spec, schema))) {
			schema.$ref = copyOf(schema.$ref, schema.$ref, drop);
		}
		partsOf(schema).forEach(drop);
	};

	/** Has one of these fields a default, in the schema or in its parts? */
	const hasFields = (schema: unknown, names: string[], seen = new Set<object>()): boolean => {
		if (!isObject(schema) || seen.has(schema)) return false;
		seen.add(schema);
		const { properties } = schema;
		if (
			isObject(properties) &&
			names.some((name) => Object.hasOwn(properties, name) && hasDefault(spec, properties[name]))
		)
			return true;
		const parts = Array.isArray(schema.allOf) ? schema.allOf : [];
		return [targetOf(spec, schema), ...parts].some((part) => hasFields(part, names, seen));
	};

	/** The same for the fields of a schema that another part of an `allOf` requires */
	const dropFields = (schema: unknown, names: string[]): void => {
		if (!isObject(schema) || !hasFields(schema, names)) return;
		const { properties, $ref: ref, allOf } = schema;
		if (isObject(properties)) for (const name of names) if (Object.hasOwn(properties, name)) drop(properties[name]);
		if (typeof ref === "string" && hasFields(targetOf(spec, schema), names)) {
			schema.$ref = copyOf(ref, `${ref} ${names}`, (copy) => dropFields(copy, names));
		}
		if (Array.isArray(allOf)) for (const part of allOf) dropFields(part, names);
	};

	const visit = (node: object): void => {
		if (!isObject(node)) return;
		const { required, properties, allOf, items, prefixItems, additionalProperties, schema } = node;
		if (isObject(properties) || Array.isArray(allOf)) {
			const names = [...new Set(requiredOf(spec, node))].sort();
			if (isObject(properties)) for (const name of names) if (Object.hasOwn(properties, name)) drop(properties[name]);
			for (const part of Array.isArray(allOf) ? allOf : []) {
				const own = requiredOf(spec, part);
				dropFields(
					part,
					names.filter((name) => !own.includes(name))
				);
			}
		}
		for (const item of [items, additionalProperties, ...(Array.isArray(prefixItems) ? prefixItems : [])]) drop(item);
		// A parameter
		if (required === true) drop(schema);
	};
	visitNodes(spec, visit);
}

/** Orval writes `order_required` and `OrderRequired` as the same name */
const plainName = (name: string) => name.replace(/[^a-z\d]/gi, "").toLowerCase();

function freeName(wanted: string, schemas: object): string {
	const taken = new Set(Object.keys(schemas).map(plainName));
	let name = wanted;
	for (let number = 2; taken.has(plainName(name)); number++) name = `${wanted}${number}`;
	return name;
}

/**
 * Orval writes the type of a schema that refers to itself as `z.ZodType<Node>`. This names only the result, and zod says
 * `unknown` for what the schema accepts. Orval's `Node` is what the schema accepts, so it is written there too. A schema
 * with a default also accepts that nothing is there.
 */
export function nameInputs(content: string, spec: OpenApiSpec): string {
	const schemas = isObject(spec.components?.schemas) ? spec.components.schemas : {};
	const optional = new Set(
		Object.keys(schemas)
			.filter((name) => hasDefault(spec, schemas[name]))
			.map(plainName)
	);
	return content.replace(
		/^(export const (\w+): z\.ZodType<\2)(?=> = )/gm,
		(_match, start: string, name: string) => `${start}, ${name}${optional.has(plainName(name)) ? " | undefined" : ""}`
	);
}
