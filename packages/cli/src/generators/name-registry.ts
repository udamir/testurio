import { nameConflictError } from "../errors.js";

/**
 * The names that one generated file declares. Constants and types are separate spaces in TypeScript,
 * so types are registered as `type Name`.
 */
export class NameRegistry {
	private readonly owners = new Map<string, string>();

	/** @param file the specification, for the error message */
	constructor(private readonly file: string) {}

	areFree(names: string[]): boolean {
		return names.every((name) => !this.owners.has(name));
	}

	/** Declares names. A name that is taken cannot be resolved here and is an error. */
	declare(names: string[], owner: string): void {
		for (const name of names) {
			const first = this.owners.get(name);
			if (first !== undefined) throw nameConflictError(name.replace(/^type /, ""), this.file, first, owner);
			this.owners.set(name, owner);
		}
	}
}
