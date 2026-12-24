/**
 * Helpers that put names and texts of a specification into generated code. A specification is not
 * trusted: whatever it holds must end up as data.
 */

/** Words that cannot be the name of a type or a constant, and the name that a generated file imports. */
const RESERVED_NAMES = new Set(
	(
		"any as async await bigint boolean break case catch class const constructor continue debugger declare default " +
		"delete do else enum export extends false finally for from function get if implements import in infer instanceof " +
		"interface intrinsic is keyof let module namespace never new null number object of package private protected " +
		"public readonly require return set static string super switch symbol this throw true try type typeof undefined " +
		"unique unknown var void while with yield z"
	).split(" ")
);

/** A string literal in single quotes. */
export function quote(text: string): string {
	return `'${JSON.stringify(text).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
}

/** The key of an object literal or of an object type. */
export function propertyKey(name: string): string {
	// A plain __proto__ in an object literal sets the prototype instead of a property
	if (name === "__proto__") return "['__proto__']";
	return /^[a-zA-Z_$][\w$]*$/.test(name) ? name : quote(name);
}

/** Text for a block comment: it stays on its line and cannot end the comment. */
export function commentText(text: string): string {
	return text.replaceAll("*/", "*\\/").replace(/\s+/g, " ");
}

/** The nearest name that can be declared, or an empty string when no character is left. */
export function identifier(text: string): string {
	const name = text.replace(/[^\w$]/g, "");
	if (/^\d/.test(name)) return `_${name}`;
	return RESERVED_NAMES.has(name) ? `${name}_` : name;
}

export function lowerFirst(name: string): string {
	return name.charAt(0).toLowerCase() + name.slice(1);
}

export function upperFirst(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1);
}
