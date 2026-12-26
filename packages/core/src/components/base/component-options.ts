/**
 * Checks of the name and the options of a component, all at its construction.
 */

import {
	checkAddress,
	checkBoolean,
	checkOptions,
	invalidOption,
	isObject,
	type OptionCheck,
	type OptionRules,
	required,
} from "../../errors/checks";
import { LIFETIMES } from "./component-roles";

/** Client "api"; only the class when the name is wrong as well */
export function componentRef(kind: string, name: unknown): string {
	return typeof name === "string" && name ? `${kind} "${name}"` : kind;
}

export function checkComponentName(kind: string, name: unknown): void {
	if (typeof name === "string" && name.trim()) return;
	throw invalidOption(kind, "name", "a text that is not empty", name);
}

/** No options at all are reported as the first required one, which is the best known */
export function checkComponentOptions(kind: string, name: unknown, options: unknown, rules: OptionRules): void {
	checkOptions(componentRef(kind, name), options ?? {}, rules);
}

function hasMethods(value: unknown, names: readonly string[]): value is Record<string, unknown> {
	return isObject(value) && names.every((name) => typeof value[name] === "function");
}

/** The option is an object with these methods. `hint` may know what the user passed instead. */
function methodCheck(expected: string, methods: readonly string[], hint: (value: unknown) => string | undefined) {
	return required((owner, path, value) => {
		const isClass = typeof value === "function" && methods.some((name) => name in Object(value.prototype));
		const text = isClass ? `create an object of it: ${path}: new ${value.name}(...).` : hint(value);
		if (!hasMethods(value, methods) || text) {
			throw invalidOption(owner, path, expected, value, text);
		}
	});
}

const COMPONENTS = {
	sync: { createClient: "Client", createServer: "Server" },
	async: { createClient: "AsyncClient", createServer: "AsyncServer" },
};

/** A protocol without `kind` is accepted by all components */
export function protocolCheck(kind: "sync" | "async", method: "createClient" | "createServer") {
	const expected = `${kind === "sync" ? "a synchronous" : "an asynchronous"} protocol object`;
	const other = kind === "sync" ? "async" : "sync";
	return methodCheck(expected, [method], (value) =>
		isObject(value) && value.kind === other ? `use ${COMPONENTS[other][method]} for this protocol.` : undefined
	);
}

export const checkDataSourceAdapter = methodCheck("a data source adapter", ["init", "dispose", "getClient"], (value) =>
	hasMethods(value, ["createPublisher"]) ? "use Publisher or Subscriber for this adapter." : undefined
);

export function queueAdapterCheck(method: "createPublisher" | "createSubscriber") {
	return methodCheck("a message queue adapter", [method], (value) =>
		hasMethods(value, ["getClient"]) ? "use DataSource for this adapter." : undefined
	);
}

/** An object with nothing but these switches */
export function switchesCheck(...names: string[]): OptionCheck {
	const rules = Object.fromEntries(names.map((name) => [name, checkBoolean]));
	return (owner, path, value) => {
		if (!isObject(value)) throw invalidOption(owner, path, `an object with ${names.join(", ")}`, value);
		for (const [name, item] of Object.entries(value)) {
			const isKnown = Object.hasOwn(rules, name);
			if (!isKnown) throw invalidOption(owner, `${path}.${name}`, `one of ${names.join(", ")}`, "an unknown option");
			if (item !== undefined) rules[name](owner, `${path}.${name}`, item);
		}
	};
}

export const checkLifetime: OptionCheck = (owner, path, value) => {
	if (LIFETIMES.some((lifetime) => lifetime === value)) return;
	throw invalidOption(owner, path, `one of ${LIFETIMES.map((lifetime) => `"${lifetime}"`).join(", ")}`, value);
};

/** The address of a server or client. Its path is refused when the protocol would ignore it. */
export function addressCheck(protocol: unknown): OptionCheck {
	const hint = isObject(protocol) ? protocol.noPathHint : undefined;
	return (owner, path, value) => {
		checkAddress(owner, path, value);
		if (typeof hint !== "string" || !isObject(value) || value.path === undefined) return;
		throw invalidOption(owner, `${path}.path`, "no path", value.path, hint);
	};
}

/** The address, or a function that chooses it */
export function addressOrFunctionCheck(protocol: unknown): OptionCheck {
	const check = addressCheck(protocol);
	return (owner, path, value) => {
		if (typeof value !== "function") check(owner, path, value);
	};
}

/** `true`, `false` or an object with parameters */
export const checkBooleanOrObject: OptionCheck = (owner, path, value) => {
	if (typeof value !== "boolean" && !isObject(value)) {
		throw invalidOption(owner, path, "true, false or an object of connection parameters", value);
	}
};

/** checkTls() reports a wrong configuration with its own error */
export const checkedLater: OptionCheck = () => {};
