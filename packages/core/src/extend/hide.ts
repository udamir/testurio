/**
 * What a module has thrown, without secrets. Whatever holds one is copied, also an object of a class, and everything
 * else stays the object that it is. So nothing is changed for the module or the test, and a part that cannot be read is
 * left out: it may hold a secret as well.
 */

import { inspect, types } from "node:util";
import { isOpen, isOpenSecret, isSecretField, isSecretKey, redactText, redactValue } from "../errors/redact";
import { setMessage } from "../errors/testurio-error";
import { isWebBody } from "../web-values";

export const HIDDEN = "***";
const NOT_READABLE = "What was thrown cannot be shown, because testurio cannot look for secrets in it.";
/** An error can lead to a whole server. What is larger than this is not searched, and nothing of it is shown */
const MAX_OBJECTS = 100_000;
/** The same for what only getters and toJSON() give. They may make new objects without an end */
const MAX_MADE = 10_000;
/** The password of a URL without one is no secret */
const EMPTY_TEXT = /''|""/g;
/** What an error always says, also when its fields are left out */
const WORDS: ReadonlySet<string> = new Set(["name", "code"]);

const JSON_OF = Symbol("what toJSON() gives");

interface Field {
	name: string;
	value: unknown;
	isEnumerable: boolean;
}
/** What was found in an object. Each part is read once, because a getter may give another object the next time */
interface Content {
	/** The objects that hold this one */
	readonly users: object[];
	readonly fields: Field[];
	/** Of a Set, or key and value of a Map in turns */
	readonly items: unknown[];
	/** What a copy leaves out, or has in another place. It is searched only */
	readonly others: unknown[];
	/** By key: what getters and toJSON() give, those of `fields` too. It may be another object each time */
	readonly made: Map<string | symbol, unknown>;
	/** Of other values that are lists of their own: what stands in their place */
	instead?: unknown;
	/** It shows a secret itself, or it cannot be read */
	isSecret: boolean;
	isReadable: boolean;
}
interface Search {
	readonly contents: ReadonlyMap<object, Content>;
	/** The objects that hold a secret, directly or further below */
	readonly holders: ReadonlySet<object>;
	readonly copies: Map<object, unknown>;
	/** What was not searched to its end, because getters and toJSON() give more and more. A copy leaves it out */
	readonly endless: ReadonlySet<object>;
}

const isReference = (value: unknown): value is object =>
	(typeof value === "object" && value !== null) || typeof value === "function";

/** The value itself when nothing in it is secret */
export function withoutSecrets(value: unknown): unknown {
	if (typeof value === "string") return redactText(value);
	if (!isReference(value)) return value;
	try {
		const search = searchIn(value);
		const shown = search && copy(value, search);
		if (shown !== undefined) return shown;
	} catch {
		// Nested so deeply that the stack is not enough
	}
	return !types.isProxy(value) && value instanceof Error ? bareError(value) : new Error(NOT_READABLE);
}

/** Another object with the same content, for a second test case */
export function copyOfError(error: Error, message: string): Error {
	const search = searchIn(error);
	const result = search ? copyError(error, search) : bareError(error);
	setMessage(result, message);
	return result;
}

/** Only class, name, code and text of the error, and `more` of its fields: the others may hold a secret of any name */
export function bareError(error: Error, more: readonly string[] = []): Error {
	const result = emptyError(error);
	const fields = [...WORDS, ...more].map((name) => ({ name, value: read(error, name), isEnumerable: name !== "name" }));
	for (const { name, value, isEnumerable } of fields) {
		const isText = typeof value === "string" || typeof value === "number";
		if (Object.hasOwn(error, name) && (isText || more.includes(name)))
			define(result, name, withoutSecrets(value), isEnumerable);
	}
	// By this field a failed check of Jest or Playwright is known
	if (isReference(read(error, "matcherResult"))) define(result, "matcherResult", {}, true);
	replaceMethods(error, result, () => undefined);
	return result;
}

// ─── Search ───

/** Undefined when there is too much of it */
function searchIn(root: object): Search | undefined {
	const contents = new Map<object, Content>([[root, emptyContent()]]);
	const holders = new Set<object>();
	const classes: ClassGetters = new Map();
	/** In the order in which they were found */
	const found = [root];
	const makers: object[] = [];
	const link = (part: unknown, user: object, content: Content) => {
		if (typeof part === "string") content.isSecret ||= isSecretText(part);
		if (!isReference(part)) return;
		const known = contents.get(part) ?? emptyContent();
		known.users.push(user);
		if (contents.has(part)) return;
		contents.set(part, known);
		found.push(part);
	};
	const linkAll = (user: object, pick: (content: Content) => readonly unknown[]) => {
		const content = contents.get(user) ?? emptyContent();
		for (const part of pick(content)) link(part, user, content);
		if (content.isSecret) holders.add(user);
	};
	let next = 0;
	/** Returns false when there are more of them than `limit` */
	const fillUpTo = (limit: number): boolean => {
		for (; next < found.length; next++) {
			if (next >= limit) return false;
			const object = found[next];
			const content = contents.get(object) ?? emptyContent();
			try {
				fill(content, object, classes);
			} catch {
				content.isReadable = false;
				content.isSecret = true;
			}
			linkAll(object, ({ fields, items, others }) => [...fields.map(({ value }) => value), ...items, ...others]);
			if (content.made.size > 0) makers.push(object);
		}
		return true;
	};
	if (!fillUpTo(MAX_OBJECTS)) return undefined;
	// Only now, so that nothing that they make takes the place of what the error has itself
	const limit = found.length + MAX_MADE;
	// The loop also comes to those that are added while it runs
	for (const maker of makers) {
		linkAll(maker, ({ made }) => [...made.values()]);
		fillUpTo(limit);
	}
	const withUsers = (objects: Iterable<object>) => {
		const all = new Set(objects);
		for (const object of all) for (const user of contents.get(object)?.users ?? []) all.add(user);
		return all;
	};
	const endless = withUsers(found.slice(next));
	return { contents, holders: withUsers([...holders, ...endless]), copies: new Map(), endless };
}

const emptyContent = (): Content => ({
	users: [],
	fields: [],
	items: [],
	others: [],
	made: new Map(),
	isSecret: false,
	isReadable: true,
});
const isSecretText = (text: string) => redactText(text) !== text;

function fill(content: Content, object: object, classes: ClassGetters): void {
	if (object instanceof ArrayBuffer || ArrayBuffer.isView(object)) {
		const bytes = bytesOf(object);
		content.instead = redactValue(bytes);
		content.isSecret = content.instead !== bytes;
		return;
	}
	if (object instanceof FormData || object instanceof URLSearchParams || object instanceof Headers) {
		const entries = new Map<unknown, unknown>(object);
		content.instead = redactValue(isWebBody(object) ? object : Object.fromEntries(object));
		content.isSecret = [...entries].some(
			([name, value]) => isSecretKey(entries, name) || (typeof value === "string" && isSecretText(value))
		);
		return;
	}
	if (object instanceof Set) for (const item of object) content.items.push(item);
	if (object instanceof Map) {
		for (const [key, value] of object) {
			const isHidden = isSecretKey(object, key) && isOpen(value);
			content.isSecret ||= isHidden;
			content.items.push(key, isHidden ? HIDDEN : value);
		}
	}
	addFields(content, object);
	// A getter of the class may make them
	if (object instanceof Error) content.others.push(read(object, "name"), read(object, "message"));
	// These show what the class keeps for itself. One that throws shows nobody anything
	if (typeof object !== "function") {
		for (const key of classGettersOf(object, classes)) addHidden(content, object, key);
	}
	const toJson = read(object, "toJSON");
	if (typeof toJson === "function") {
		content.made.set(JSON_OF, settled(attempt(() => Reflect.apply(toJson, object, [""]))));
	}
	if (typeof read(object, inspect.custom) === "function")
		content.isSecret ||= isSecretText((attempt(() => inspect(object)) ?? "").replace(EMPTY_TEXT, ""));
}

/** The search has made it, for example with the getter of a client that connects. So its error is told by nobody */
function settled(value: unknown): unknown {
	// Not then() of its class: that may begin the work
	if (types.isPromise(value)) Reflect.apply(Promise.prototype.then, value, [undefined, () => {}]);
	return value;
}

/** What cannot be read may be a secret */
function orSecret(content: Content, look: () => void): void {
	try {
		look();
	} catch {
		content.isSecret = true;
	}
}

function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
	if (value instanceof Uint8Array) return value;
	return value instanceof ArrayBuffer
		? new Uint8Array(value)
		: new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

function addFields(content: Content, object: object): void {
	for (const key of typeof object === "function" ? Object.keys(object) : Reflect.ownKeys(object)) {
		const { enumerable = false, get } = Object.getOwnPropertyDescriptor(object, key) ?? {};
		const isStack = key === "stack" && object instanceof Error;
		if (key === "length" && Array.isArray(object)) continue;
		// No report reads such a getter. The copy has it too, see replaceMethods()
		if (typeof key === "symbol" || (get && !enumerable && !isStack)) {
			addHidden(content, object, key);
			continue;
		}
		orSecret(content, () => {
			const isGetter = get !== undefined && !isStack;
			const given: unknown = Reflect.get(object, key);
			const isHidden = isOpenSecret(object, key);
			const value = isHidden ? HIDDEN : given;
			if (isGetter) content.made.set(key, settled(value));
			content.isSecret ||= isHidden;
			content.fields.push({ name: key, value: isGetter ? undefined : value, isEnumerable: enumerable });
		});
	}
}

/** What a copy leaves out, or has as a getter */
function addHidden(content: Content, object: object, key: string | symbol): void {
	const isGetter = !Object.hasOwn(Object.getOwnPropertyDescriptor(object, key) ?? {}, "value");
	const value = isGetter ? settled(read(object, key)) : read(object, key);
	content.isSecret ||= isHiddenKey(object, key, value);
	if (isGetter) content.made.set(key, value);
	else content.others.push(value);
}

/** A URL without a password has an empty one, which is no secret */
function isHiddenKey(holder: object, key: string | symbol, value: unknown): boolean {
	const name = typeof key === "symbol" ? (key.description ?? "") : key;
	return value !== "" && isSecretField(holder, name) && isOpen(value);
}

/** By the prototype of an object: the getters of its class and of those above. Read once, most objects share a few */
type ClassGetters = Map<object, readonly (string | symbol)[]>;
function classGettersOf(object: object, classes: ClassGetters): readonly (string | symbol)[] {
	const prototype: unknown = Object.getPrototypeOf(object);
	if (!isReference(prototype)) return [];
	const keys = classes.get(prototype) ?? [...new Set(gettersFrom(prototype))];
	classes.set(prototype, keys);
	return keys;
}

/** The getters of this object and of its classes. `__proto__` of Object is none */
function gettersFrom(source: object): (string | symbol)[] {
	const result: (string | symbol)[] = [];
	let owner: unknown = source;
	while (isReference(owner) && owner !== Object.prototype && owner !== Error.prototype) {
		for (const key of Reflect.ownKeys(owner)) if (Object.getOwnPropertyDescriptor(owner, key)?.get) result.push(key);
		owner = Object.getPrototypeOf(owner);
	}
	return result;
}

// ─── Copy ───

/** Undefined for what cannot be copied */
function copy(value: unknown, search: Search): unknown {
	if (typeof value === "string") return redactText(value);
	if (!isReference(value) || !search.holders.has(value)) return value;
	if (search.copies.has(value)) return search.copies.get(value);
	const content = search.contents.get(value);
	if (!content?.isReadable || typeof value === "function") return undefined;
	if (content.instead !== undefined) return content.instead;
	if (value instanceof Error) return copyError(value, search);
	const result: object = value instanceof Map ? new Map() : value instanceof Set ? new Set() : emptyLike(value);
	search.copies.set(value, result);
	const items = content.items.map((item) => copy(item, search));
	if (result instanceof Set) for (const item of items) result.add(item);
	if (result instanceof Map)
		for (let index = 0; index < items.length; index += 2) result.set(items[index], items[index + 1]);
	complete(value, result, content, search);
	return result;
}

function emptyLike(value: object): object {
	return Array.isArray(value) ? new Array(value.length) : {};
}

function copyError(error: Error, search: Search): Error {
	const result = emptyError(error);
	search.copies.set(error, result);
	const content = search.contents.get(error) ?? emptyContent();
	complete(error, result, content, search);
	return result;
}

/** Of the same class, so that `instanceof` works, with its text and stack */
function emptyError(error: Error): Error {
	const result = new Error(redactText(String(read(error, "message") ?? "")));
	Object.setPrototypeOf(result, Object.getPrototypeOf(error));
	const stack = read(error, "stack");
	define(result, "stack", typeof stack === "string" ? redactText(stack) : undefined);
	return result;
}

function complete(source: object, target: object, { fields, made }: Content, search: Search): void {
	const isEndless = (key: string | symbol) => {
		const value = made.get(key);
		return isReference(value) && search.endless.has(value);
	};
	for (const { name, value: own, isEnumerable } of fields) {
		if (target instanceof Error && (name === "message" || name === "stack")) continue;
		if (isEndless(name)) continue;
		const value = made.has(name) ? made.get(name) : own;
		const shown = copy(value, search);
		if (shown !== undefined || value === undefined) define(target, name, shown, isEnumerable);
	}
	const get = (key: string | symbol) => {
		if (isEndless(key)) return undefined;
		const value = settled(read(source, key));
		return isHiddenKey(source, key, value) ? HIDDEN : withoutSecrets(value);
	};
	replaceMethods(source, target, get);
	if (isEndless(JSON_OF)) {
		// Without the function reports show the fields
		define(target, "toJSON", undefined);
	} else if (made.has(JSON_OF)) {
		const json = copy(made.get(JSON_OF), search);
		define(target, "toJSON", () => json);
	}
}

/** What reads private fields of the class would throw in the copy: a getter, and the functions that reports call */
function replaceMethods(source: object, target: object, get: (key: string | symbol) => unknown): void {
	for (const key of gettersFrom(source)) {
		if (Object.hasOwn(target, key)) continue;
		Object.defineProperty(target, key, { get: () => get(key), enumerable: false, configurable: true });
	}
	if (typeof read(source, "toJSON") === "function") define(target, "toJSON", () => undefined);
	if (!(target instanceof Error)) return;
	if (Reflect.has(target, inspect.custom)) define(target, inspect.custom, undefined);
	if (Reflect.get(target, "toString") !== Error.prototype.toString)
		define(target, "toString", Error.prototype.toString);
}

/** Undefined when it throws */
export function read(source: object, key: string | symbol): unknown {
	return attempt(() => Reflect.get(source, key));
}

function attempt<T>(run: () => T): T | undefined {
	try {
		return run();
	} catch {
		return undefined;
	}
}

/** Not an assignment: that of "__proto__" would change the target, and one to a getter would throw */
export function define(target: object, name: string | symbol, value: unknown, enumerable = false): void {
	Object.defineProperty(target, name, { value, enumerable, writable: true, configurable: true });
}
