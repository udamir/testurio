/**
 * Everything in a query is text. Where the schema of an operation says number or boolean, its hooks get one.
 */

import { isDeepStrictEqual } from "node:util";
import { isObject } from "../../errors/checks";
import type { SchemaLike } from "../../validation";
import type { HttpQuery, HttpRequest } from "./http.types";
import { checkDepth, definitionOf, fieldsOfSchema } from "./routes";

/** Asks a schema by trying: it need not be one of zod */
export function accepts(schema: unknown, value: unknown): boolean {
	if (!isObject(schema) || typeof schema.parse !== "function") return false;
	try {
		schema.parse(value);
		return true;
	} catch {
		return false;
	}
}

/**
 * The number or boolean that a text stands for. An empty text has none, and neither has one that is too big for a number.
 */
export function plainValue(text: unknown): number | boolean | undefined {
	if (typeof text !== "string") return undefined;
	if (text === "true" || text === "false") return text === "true";
	const number = Number(text);
	return text.trim() !== "" && Number.isFinite(number) ? number : undefined;
}

// ─── What a schema says ───

type Plain = string | number | boolean;

/** The schemas that a value meets first: what is in an optional(), the forms of a union, the items of a list */
function innerSchemas({
	innerType,
	options,
	element,
	items,
	rest,
	left,
	right,
	getter,
	...def
}: Record<string, unknown>) {
	const first = def.type === "pipe" ? def.in : undefined;
	const later = typeof getter === "function" ? getter() : undefined;
	return [innerType, options, element, items, rest, left, right, first, later].flat().filter(isObject);
}

/** The same names for the definitions of zod 3. What is not here is asked itself, see `readingOf()` */
const CLASSIC_KINDS = new Map<unknown, string>([
	["ZodString", "string"],
	["ZodNumber", "number"],
	["ZodBoolean", "boolean"],
	["ZodAny", "any"],
	["ZodUnknown", "unknown"],
	["ZodIntersection", "intersection"],
	["ZodPipeline", "pipe"],
]);

/** What a schema of zod says about itself, nothing for others */
function kindOf(schema: unknown): Record<string, unknown> {
	const def = isObject(schema) ? schema._def : undefined;
	if (!isObject(def) || typeof def.typeName !== "string") return definitionOf(schema);
	const { typeName, type, schema: inner, effect, ...rest } = def;
	if (typeName === "ZodArray" || typeName === "ZodBranded") return { type: typeName, element: type };
	const change = isObject(effect) ? effect.type : undefined;
	if (change === "refinement") return { type: typeName, innerType: inner };
	if (change === "transform") return { type: "pipe", in: inner };
	return { ...rest, type: CLASSIC_KINDS.get(typeName) ?? typeName };
}

/** Kinds of schemas that take everything, a text and a number */
const TAKES_ALL = new Set<unknown>(["transform", "unknown"]);

/** What a schema takes of a text and the number or boolean it stands for. `any` wins in `.and()`, as in the types */
type Reading = ReadonlySet<"any" | "text" | "value">;
const TEXT: Reading = new Set(["text"]);
const VALUE: Reading = new Set(["value"]);
const ALL: Reading = new Set(["text", "value"]);
const ANY: Reading = new Set(["any"]);
const NEITHER: Reading = new Set();

interface Place {
	/** The schemas around this one */
	path: ReadonlySet<unknown>;
	/** Something is done with the result, so `z.coerce.number()` gets the text */
	isPiped: boolean;
}

/** The answer is the same as that of the types of the hooks */
function readingOf(schema: unknown, text: string, value: Plain, { path, isPiped }: Place): Reading {
	if (path.has(schema)) return NEITHER;
	checkDepth(path.size);
	const def = kindOf(schema);
	if (def.type === "any") return ANY;
	if (TAKES_ALL.has(def.type)) return ALL;
	if (def.coerce === true && (def.type !== "number" || isPiped)) return ALL;
	if (def.type === "string") return TEXT;
	if (def.type === typeof value) return VALUE;
	// It would make 1 of true
	if (def.coerce === true) return NEITHER;

	const inner = innerSchemas(def);
	if (inner.length > 0) {
		const place = { path: new Set([...path, schema]), isPiped: isPiped || def.type === "pipe" };
		const readings = inner.map((one) => readingOf(one, text, value, place));
		return def.type === "intersection" ? commonOf(readings) : new Set(readings.flatMap((reading) => [...reading]));
	}
	if (accepts(schema, text)) return TEXT;
	return accepts(schema, value) ? VALUE : NEITHER;
}

/** A value of `.and()` has to fit to both sides. One that refuses this text and its number says nothing. */
function commonOf(readings: Reading[]): Reading {
	if (readings.some((reading) => reading.has("any"))) return ANY;
	const [first = NEITHER, ...others] = readings.filter(({ size }) => size > 0);
	return new Set([...first].filter((kind) => others.every((reading) => reading.has(kind))));
}

/** One that takes any text keeps it, also when it takes numbers as well */
function typedText(schema: unknown, text: string): Plain {
	const value = plainValue(text);
	if (value === undefined) return text;
	const reading = readingOf(schema, text, value, { path: new Set(), isPiped: false });
	return reading.size === 1 && reading.has("value") ? value : text;
}

/** The value of a field as its schema wants it: the value itself when it stays a text, or when nobody can tell */
function typedValue(schema: unknown, value: string | string[]): Plain | Plain[] {
	const texts = [value].flat();
	try {
		// Only zod says what is in a list. Others are asked with all of it: one item can be too few.
		if (!kindOf(schema).type) {
			if (accepts(schema, value) || accepts(schema, texts)) return value;
			const values = texts.map((text) => plainValue(text) ?? text);
			if (accepts(schema, values)) return Array.isArray(value) ? values : values[0];
		}
		return Array.isArray(value) ? value.map((text) => typedText(schema, text)) : typedText(schema, value);
	} catch {
		// A schema can run code of the user, for example that of z.lazy()
		return value;
	}
}

type Texts = NonNullable<HttpRequest["query"]>;
type Values = Record<string, Plain | Plain[]>;

/** The values that become numbers or booleans, undefined when there is none */
function typedValues(query: Texts, fields: Record<string, unknown>): Values | undefined {
	const found: Values = {};
	for (const [name, value] of Object.entries(query)) {
		if (!Object.hasOwn(fields, name)) continue;
		const typed = typedValue(fields[name], value);
		if (!isDeepStrictEqual(typed, value)) found[name] = typed;
	}
	return Object.keys(found).length > 0 ? found : undefined;
}

// ─── Requests ───

type RequestView = Omit<HttpRequest, "query"> & { query?: HttpQuery };

interface View {
	/** What the hooks of an operation get */
	request: RequestView;
	/** The numbers and booleans in it as they were given, because a hook may write into them */
	typed?: Values;
}

/** By request as it arrived, and by operation: two operations of one route can have different schemas */
const views = new WeakMap<object, Map<string, View>>();

/**
 * A request as the hooks of an operation get it: the same for all of them, and the request itself when nothing in it
 * becomes a number or a boolean.
 */
export function requestForHooks(operation: string, schema: SchemaLike | undefined, request: HttpRequest): RequestView {
	const { query, params } = request;
	if (!query || Object.keys(query).length === 0) return request;
	const known = views.get(request) ?? new Map<string, View>();
	const view = known.get(operation) ?? viewOf(request, query, schema);
	views.set(request, known.set(operation, view));
	// Each hook writes its path parameters into the request that arrived
	if (params && view.typed) view.request.params = { ...view.request.params, ...params };
	return view.request;
}

function viewOf(request: HttpRequest, query: Texts, schema: SchemaLike | undefined): View {
	const fields = fieldsOfSchema(fieldsOfSchema(schema)?.query);
	const typed = fields && typedValues(query, fields);
	if (!typed) return { request };
	return { request: { ...request, query: { ...query, ...structuredClone(typed) } }, typed };
}

/**
 * The query of a request that is sent on: a value that no hook has changed is the text that came, for example `007`
 *
 * @param received - The request as it arrived
 * @param texts - Its query
 */
export function withOriginalTexts(received: HttpRequest, query: HttpQuery, texts: HttpQuery): HttpQuery {
	const given = [...(views.get(received)?.values() ?? [])].flatMap(({ typed }) => (typed ? [typed] : []));
	if (given.length === 0) return query;
	return Object.fromEntries(
		Object.entries(query).map(([name, value]) => {
			const typed = given.filter((values) => Object.hasOwn(values, name)).map((values) => [values[name]].flat());
			if (typed.length === 0 || value === undefined) return [name, value];
			const originals = [texts[name] ?? []]
				.flat()
				.map((text, i) => ({ text, values: typed.map((values) => values[i]) }));
			return [name, Array.isArray(value) ? itemTexts(value, originals) : itemTexts([value], originals)[0]];
		})
	);
}

interface OriginalItem {
	text: Plain;
	/** What the hooks got for it, one for each operation */
	values: Plain[];
}

/**
 * The items of a list with their texts. Equal values can have different texts, `1` and `01`. When there are as many of a
 * value as before, they keep their order, wherever they are now. When a hook has added or removed one, the one at its old
 * place comes first, and then the first text that is left. So each text is sent once, and a new item as it is.
 */
function itemTexts(items: Plain[], originals: OriginalItem[]): Plain[] {
	const left = new Map<Plain, Set<OriginalItem>>();
	for (const original of originals) {
		for (const value of original.values) left.set(value, (left.get(value) ?? new Set()).add(original));
	}
	const take = (original: OriginalItem) => {
		for (const value of original.values) left.get(value)?.delete(original);
		return original.text;
	};
	const counts = new Map<Plain, number>();
	for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
	const isChanged = new Map([...counts].map(([value, count]) => [value, count !== left.get(value)?.size]));

	const atTheirPlaces = items.map((item, i) => {
		const original = originals[i];
		return isChanged.get(item) && original?.values.includes(item) ? take(original) : undefined;
	});
	return items.map((item, i) => {
		if (atTheirPlaces[i] !== undefined) return atTheirPlaces[i];
		const [first] = left.get(item) ?? [];
		return first ? take(first) : item;
	});
}
