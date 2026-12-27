/**
 * Another reporter that writes to the terminal during a run.
 */

/** Those of Vitest */
const TERMINAL_REPORTERS = ["default", "verbose", "dot", "tree", "minimal", "agent", "tap", "tap-flat"];

/**
 * Exports of `vitest/node`: each of them is one of these, or extends it. By name, because a project can have two copies
 * of Vitest, whose classes are not the same.
 */
const TERMINAL_CLASSES = ["DefaultReporter", "DotReporter", "TapReporter"];

/**
 * Name of the first one: also of an object whose class extends a reporter of Vitest. One that is given by its path
 * looks like any other text.
 *
 * @param own - The reporter that asks
 */
export function secondReporter(reporters: ReadonlyArray<object | string>, own?: object): string | undefined {
	const all = reporters.map((one) => (Array.isArray(one) ? one[0] : one));
	const name = TERMINAL_REPORTERS.find((name) => all.includes(name));
	if (name) return name;
	const others = all.filter((one) => typeof one === "object" && one !== own).map(classNames);
	return others.find((names) => names.some((name) => TERMINAL_CLASSES.includes(name)))?.[0];
}

/** Of its class and of those that it extends. A class without a name is left out */
function classNames(object: object): string[] {
	const names: string[] = [];
	let type: unknown = object.constructor;
	while (typeof type === "function") {
		names.push(type.name);
		type = Object.getPrototypeOf(type);
	}
	return names.filter((name) => name && name !== "default");
}
