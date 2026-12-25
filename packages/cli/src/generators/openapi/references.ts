import { getValueByPath, parsePointer } from "api-ref-bundler";

/** A `$ref` that leads back to itself describes nothing. */
export class CircularReferenceError extends Error {
	constructor(readonly ref: string) {
		super(`The $ref "${ref}" leads only to itself.`);
		this.name = "CircularReferenceError";
	}
}

/**
 * Follows the `$ref` of an object in a bundled document, in which every reference is local.
 * An object without `$ref` is returned as it is.
 */
export function resolveReference<T extends object>(document: object, value: T): T {
	const visited = new Set<string>();
	let current = value;
	while ("$ref" in current && typeof current.$ref === "string") {
		const ref = current.$ref;
		if (visited.has(ref)) throw new CircularReferenceError(ref);
		visited.add(ref);
		const target: T | undefined = getValueByPath(document, parsePointer(ref.slice(ref.indexOf("#") + 1)));
		if (target === undefined) return current;
		current = target;
	}
	return current;
}

/** Throws when a `$ref` anywhere in the document leads only to itself. */
export function assertReferencesResolve(document: object): void {
	const visited = new Set<object>();
	const queue: object[] = [document];
	for (const node of queue) {
		if (visited.has(node)) continue;
		visited.add(node);
		resolveReference(document, node);
		for (const child of Object.values(node)) {
			if (typeof child === "object" && child !== null) queue.push(child);
		}
	}
}
