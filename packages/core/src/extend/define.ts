import { LIFETIMES } from "../components/base/component-roles";
import type { ModuleCode } from "../errors/catalogue";
import { isObject, isSimilar } from "../errors/checks";
import { createError } from "../errors/create-error";
import { addSecretNames } from "../errors/redact";
import { describeValue } from "../errors/shorten";
import { TesturioError } from "../errors/testurio-error";
import { patience } from "../execution/time-limit";
import type { Holder } from "./contract";
import type { Component, ComponentDefinition, EventOptions, EventType, FreeNames } from "./types";
import { CONTRACT, VERSION } from "./version";

/** What the engine reads of an event. `root` is the same for all names of it */
export interface EventPart {
	kind: string;
	operation?: string;
	is?: (from: object, operation: string) => boolean;
	options: EventOptions;
	root: object;
}
/** Only event() makes a `root`, always together with the other fields */
export function isEvent(value: unknown): value is EventPart {
	return isObject(value) && typeof value.kind === "string" && isObject(value.root) && isObject(value.options);
}

/**
 * Something that hooks and waits can be made for. Call it once for each kind, outside of steps(), and make names with of().
 * T: what tests see. A: what a hook may answer, default nothing. From: where it comes from, for example a connection.
 */
export function event<T, A = never, From extends object = object>(
	kind: string,
	options: EventOptions = {}
): EventType<T, A, From> {
	const root = {};
	type Named<U, B> = EventType<U, B, From> & { options: EventOptions; root: object; is: unknown };
	const make = <U, B>(operation?: string, is?: (from: From, operation: string) => boolean): Named<U, B> => ({
		kind,
		operation,
		is,
		options,
		root,
		of: make,
	});
	return make<T, A>();
}

/** Names that a component has already */
const TAKEN = ["name", "kind", "~testurio"];
const COMPONENT: readonly (keyof ComponentDefinition<unknown, unknown, unknown>)[] = [
	"kind",
	"name",
	"role",
	"lifetime",
	"secrets",
	"resources",
	"start",
	"stop",
	"resume",
	"testCase",
	"steps",
	"schema",
	"expose",
	"addresses",
	"hooksReady",
	"testCaseFailed",
	"stepsEnded",
];
const DATA = ["kind", "name", "role", "lifetime", "secrets", "resources", "testCase"];
// Not as an object with a key for the lifetime: `testurio run` takes that for a kept component when it reads this file
const CHOICES = new Map<string, readonly string[]>([
	["role", ["resource", "server", "proxy", "client"]],
	["lifetime", LIFETIMES],
]);

/** The compiler has said it already, but not to JavaScript */
function checkDefinition(owner: string, definition: object, known: readonly string[], needed: readonly string[]): void {
	const refuse = (path: string, expected: string, received: string, hint?: string) =>
		createError("ERR_INVALID_OPTION", { owner, path, expected, received, hint });
	for (const [name, value] of Object.entries(definition)) {
		const similar = known.find((option) => isSimilar(option, name));
		if (!known.includes(name))
			throw refuse(name, `one of ${known.join(", ")}`, "an unknown option", similar && `did you mean "${similar}"?`);
		if (value === undefined) continue;
		if ((name === "name" || name === "kind") && (typeof value !== "string" || value.trim() === ""))
			throw refuse(name, "a text that is not empty", describeValue(value));
		if (!DATA.includes(name) && typeof value !== "function") throw refuse(name, "a function", describeValue(value));
		const choices = CHOICES.get(name);
		if (choices && !choices.includes(value)) throw refuse(name, `one of ${choices.join(", ")}`, describeValue(value));
	}
	for (const name of needed)
		if (Reflect.get(definition, name) === undefined)
			throw refuse(name, name === "steps" ? "a function" : "a text that is not empty", "undefined");
}

/** A component for `components` of a scenario, or for `t.use()`. See ComponentDefinition */
// The defaults are for a module without start(), testCase or steps to infer them from
export function defineComponent<S = undefined, O = undefined, Steps = unknown, Exposed extends FreeNames = object>(
	definition: ComponentDefinition<S, O, Steps, Exposed>
): Component<Steps> & Exposed {
	checkDefinition("defineComponent()", definition, COMPONENT, ["kind", "name", "steps"]);
	const { kind, name } = definition;
	addSecretNames(definition.secrets);
	const holder: Holder<S> = {};
	const state = () => {
		if (!holder.started)
			throw createError("ERR_NOT_STARTED", {
				componentType: kind,
				component: name,
				state: holder.hasStopped ? "stopped" : "created",
				method: "state",
			});
		return holder.started.state;
	};
	const part = { contract: CONTRACT, version: VERSION, type: "component", definition, holder };
	const component: Component<Steps> = { name, kind, "~testurio": part };
	const exposed = Object.getOwnPropertyDescriptors(definition.expose?.(state) ?? {});
	const taken = TAKEN.find((name) => Object.hasOwn(exposed, name));
	if (taken)
		throw createError("ERR_INVALID_OPTION", {
			owner: `defineComponent() of ${kind} "${name}"`,
			path: "expose",
			expected: "properties with other names than name and kind",
			received: describeValue(taken),
		});
	Object.defineProperties(component, exposed);
	if (hasAll<Component<Steps>, Exposed>(component, exposed)) return component;
	throw createError("ERR_INVALID_OPTION", {
		owner: "defineComponent()",
		path: "expose",
		expected: "a function that returns an object",
		received: "something else",
	});
}
/** Properties with getters cannot be spread, so the compiler does not see that they are there. Their types come from `expose` itself */
const hasAll = <T extends object, More>(target: T, added: object): target is T & More =>
	Object.keys(added).every((name) => name in target);

type Exact<T> = <X>() => X extends [T] ? 1 : 2;
type IsTaken<Names> = [Names] extends [never] ? "new" : "taken";
/**
 * Refuses names of More that are in Known already. In a function for any component, C is a type parameter and nobody
 * knows its names yet. The compiler then leaves out a branch whose condition is false for `any`, so the refusal is
 * that branch: Exact<any> is not Exact<"taken">. Then a name is only checked at run time, or by `login?: never` in the
 * steps that the function asks for.
 */
type NewNames<More, Known, Taken = Extract<keyof More, keyof Known>> = [IsTaken<Taken>, Exact<IsTaken<Taken>>] extends [
	"taken",
	Exact<"taken">,
]
	? { readonly [K in Taken & PropertyKey]: never }
	: unknown;

type StepsOf<C extends Component> = NonNullable<C["~testurio"]["steps"]>;
/** createStepBuilder() of a built-in component would give the steps without the added ones */
export type WithSteps<C extends Component, More> = Omit<C, "~testurio" | "createStepBuilder"> &
	Component<StepsOf<C> & More>;

/** The component with more steps. The given one stays as it was, and for a scenario both are the same one */
export function withSteps<C extends Component, More extends object>(
	component: C,
	more: (steps: StepsOf<C>) => More & NewNames<More, StepsOf<C>>
): WithSteps<C, More> {
	const hasComponent = isObject(component) && isObject(component["~testurio"]);
	if (hasComponent && typeof more === "function") {
		const part = { contract: CONTRACT, version: VERSION, type: "steps", base: component, more };
		const view: unknown = new Proxy(component, {
			get(target, key) {
				if (key === "~testurio") return part;
				const value: unknown = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		if (isExtended<C, More>(view, part)) return view;
	}
	throw createError("ERR_INVALID_ARGUMENT", {
		method: "withSteps",
		owner: "testurio/extend",
		argument: hasComponent ? "more" : "component",
		expected: hasComponent ? "a function that returns an object with the new steps" : "a component",
		received: describeValue(hasComponent ? more : component),
	});
}
/** The proxy gives this part, and all else is that of the component */
const isExtended = <C extends Component, More>(view: unknown, part: object): view is WithSteps<C, More> =>
	isObject(view) && view["~testurio"] === part;

/** An error with a code of the module: "shell/EXIT". `fix` tells what to do */
export function moduleError(
	code: ModuleCode,
	message: string,
	options: { fix?: string; cause?: unknown } = {}
): TesturioError {
	const { fix, cause } = options;
	return new TesturioError(fix ? `${message}\n  Fix: ${fix}` : message, { code, cause });
}

/** For the time limit of a library: the same number, or undefined for no limit while a debugger is attached */
export function timeLimit(limit: number | undefined): number | undefined {
	return patience(limit);
}
