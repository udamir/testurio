/**
 * The method of a module that the test calls now. It gives a step its name and its line, so an author gives neither,
 * and it does not matter in which file or package the module is.
 */
import { isObject } from "../errors/checks";
import { createError } from "../errors/create-error";
import { describeValue } from "../errors/shorten";

interface Entry {
	readonly name: string;
	readonly call: (...args: never[]) => unknown;
}
let current: Entry | undefined;

export function entryName(): string {
	if (current) return current.name;
	throw createError("ERR_INVALID_OPTION", {
		owner: "defineComponent()",
		path: "steps",
		expected: "steps that its methods make when the test calls them",
		received: "a step that was made outside of such a method",
		hint: "return plain objects with methods, also from the methods of a chain.",
	});
}
/** Frames of the module end with this function */
export const entryCall = (): ((...args: never[]) => unknown) | undefined => current?.call;

const views = new WeakMap<object, object>();
/** All views, with what is behind them */
const originals = new WeakMap<object, object>();

/** Objects with methods that a chain gives back. Not the values of other libraries. */
function isChain(value: unknown): value is object {
	if (typeof value !== "object" || value === null || originals.has(value)) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return (
		prototype === Object.prototype || prototype === null || (typeof prototype === "object" && CHAINS.has(prototype))
	);
}
/** Prototypes of the chains of testurio */
export const CHAINS = new WeakSet<object>();

/** The same object, but each call of the test is noted */
const watched = (value: unknown): unknown => (isChain(value) ? watch(value) : value);

/** What steps() has returned, or the function of withSteps() */
export function stepsObject(value: unknown, owner = "defineComponent()"): object {
	if (isObject(value)) return value;
	throw createError("ERR_INVALID_OPTION", {
		owner,
		path: "steps",
		expected: "a function that returns an object with the steps",
		received: `one that returns ${describeValue(value)}`,
	});
}

/** A view may not give another function than a frozen object has. So it stands before a copy, and still reads the object */
function openCopy(value: object): object | undefined {
	const properties: Record<string, PropertyDescriptor> = Object.getOwnPropertyDescriptors(value);
	if (Object.values(properties).every(({ configurable }) => configurable)) return undefined;
	const open = Object.fromEntries(
		Object.entries(properties).map(([name, property]) => [name, { ...property, configurable: true }])
	);
	return Object.create(Object.getPrototypeOf(value), open);
}

/** Names that an object of the author has. Methods of a class are on its prototype */
function namesOf(value: object): Set<PropertyKey> {
	const names = new Set<PropertyKey>();
	for (let at: object | null = value; at && at !== Object.prototype; at = Object.getPrototypeOf(at))
		for (const name of Reflect.ownKeys(at)) names.add(name);
	names.delete("constructor");
	return names;
}

/** What steps() returns: any object, also an instance of a class */
export function watch(value: object): object {
	if (originals.has(value)) return value;
	const known = views.get(value);
	if (known) return known;
	const view = new Proxy(openCopy(value) ?? value, {
		get(_, key) {
			const target = value;
			const member: unknown = Reflect.get(target, key, target);
			if (typeof key === "symbol") return member;
			// The instance of a class returns itself
			const next = (result: unknown) => (result === target ? view : watched(result));
			if (typeof member !== "function") return next(member);
			const call = (...args: never[]): unknown => {
				const outer = current;
				// Steps that a module makes with other steps have the name of the inner and the line of the outer call
				current = { name: key, call: outer?.call ?? call };
				try {
					return next(Reflect.apply(member, target, args));
				} finally {
					current = outer;
				}
			};
			return call;
		},
	});
	views.set(value, view);
	originals.set(view, value);
	return view;
}

/** What a method gives back to go on with the steps, and not the chain of a hook */
function isSteps(value: object): boolean {
	const original = originals.get(value);
	return original !== undefined && !CHAINS.has(Object.getPrototypeOf(original));
}

/** The steps of `base` and more. `base` stays as it is, and its chains go on with the steps that were added. */
export function extended(base: object, added: object): object {
	const names = namesOf(added);
	for (const name of names)
		if (name in base)
			throw createError("ERR_INVALID_OPTION", {
				owner: "withSteps()",
				path: String(name),
				expected: "the name of a new step",
				received: "a name that the component has already",
			});
	const own = watch(added);
	const layers = new WeakMap<object, object>();
	const next = (value: unknown): unknown =>
		typeof value === "object" && value !== null && (value === base || isSteps(value)) ? layer(value) : value;
	const layer = (target: object): object => {
		const known = layers.get(target);
		if (known) return known;
		const view = new Proxy(target, {
			has: (_, key) => names.has(key) || key in target,
			get(_, key) {
				// First, because the steps of `base` may have an answer for every name
				const isAdded = names.has(key) && (target === base || !(key in target));
				const owner = isAdded ? own : target;
				const member: unknown = Reflect.get(owner, key, owner);
				if (typeof key === "symbol") return member;
				if (typeof member !== "function") return next(member);
				return (...args: never[]) => next(Reflect.apply(member, owner, args));
			},
		});
		layers.set(target, view);
		originals.set(view, target);
		return view;
	};
	return layer(base);
}
