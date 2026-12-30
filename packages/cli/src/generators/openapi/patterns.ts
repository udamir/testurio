/** Keywords whose children have names from the specification, also names of other keywords */
const MAPS = new Set(
	(
		"properties patternProperties $defs definitions dependentSchemas schemas responses parameters headers " +
		"requestBodies callbacks pathItems paths content encoding"
	).split(" ")
);
/** Keywords that hold values, not schemas */
const VALUES = new Set(["default", "example", "examples", "enum", "const"]);

/** Visits every object that describes something. The values of `example` and the like describe nothing. */
export function visitNodes(node: unknown, visit: (node: object) => void): void {
	if (typeof node !== "object" || node === null) return;
	if (!Array.isArray(node)) visit(node);
	for (const [name, value] of Object.entries(node)) {
		if (VALUES.has(name)) continue;
		if (MAPS.has(name) && typeof value === "object" && value !== null) {
			for (const child of Object.values(value)) visitNodes(child, visit);
		} else visitNodes(value, visit);
	}
}

/**
 * Orval cuts a slash at the start and at the end of a `pattern`, as if it were a literal of JavaScript.
 * Writes patterns with such a slash so that they mean the same and have it no longer there.
 */
export function protectSlashes(spec: object): void {
	visitNodes(spec, (node) => {
		if ("pattern" in node && typeof node.pattern === "string") node.pattern = protectPattern(node.pattern);
	});
}

function protectPattern(pattern: string): string {
	// No text matches this as it is: somebody wrote a literal, and Orval makes the intended pattern of it
	if (/^\/\^.*\$\/$/s.test(pattern)) return pattern;
	const start = pattern.startsWith("/") ? `\\${pattern}` : pattern;
	return start.endsWith("/") ? `${start}(?:)` : start;
}
