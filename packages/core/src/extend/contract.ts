/**
 * What a module gives to testurio, and how a running testurio takes it.
 *
 * defineComponent() and withSteps() only describe. The copy of testurio that runs the scenario does
 * the work. So the copy that a module has imported may be another one: only the form of the description has to fit.
 * A built-in component brings its own code. It has to be of the same version.
 */
import type { ITestCaseContext, Component as RunningComponent } from "../components/base/base.types";
import { isObject } from "../errors/checks";
import { createError } from "../errors/create-error";
import { extended, stepsObject } from "./entry";
import { KitComponent } from "./kit-component";
import type { AnyDefinition } from "./types";
import { CONTRACT, VERSION } from "./version";

/** `started` is there from the end of start() to the stop */
export interface Holder<S = unknown> {
	started?: { state: S };
	hasStopped?: boolean;
}
export type Part =
	| { contract: number; version: string; type: "component"; definition: AnyDefinition; holder: Holder }
	| { contract: number; version: string; type: "steps"; base: object; more: (steps: object) => object }
	| { contract: number; version: string; type: "class" };

/** A component as the scenario uses it, and how it makes the steps */
export interface Resolved {
	component: RunningComponent;
	steps(context: ITestCaseContext): unknown;
}

const running = new WeakMap<object, KitComponent>();
/** The steps of each test case, for what withSteps() has made */
const made = new WeakMap<object, WeakMap<ITestCaseContext, object>>();

/** Made by testurio, of whatever version */
interface Head {
	contract: number;
	version: string;
	type: string;
}
const isHead = (value: unknown): value is Head =>
	isObject(value) && typeof value.contract === "number" && typeof value.type === "string";

/** The fields that the engine reads. What is in a definition, defineComponent() has checked */
function isPart(value: object): value is Part {
	if (!isObject(value)) return false;
	const { type, definition, holder, base, more } = value;
	if (type === "component") return isObject(definition) && isObject(holder);
	if (type === "steps") return isObject(base) && typeof more === "function";
	return type === "class";
}

/** Of a component that testurio has made. It throws when this version cannot run it */
export function partOf(value: unknown): Part | undefined {
	const head = isObject(value) ? value["~testurio"] : undefined;
	if (!isObject(value) || !isHead(head)) return undefined;
	checkContract(value, head);
	return isPart(head) ? head : undefined;
}
/** Something that scenario() and test.use() take. The components of testurio and of the kit all have name and kind */
export function isGiven(value: unknown): value is { readonly name: string; readonly kind: string } {
	return isObject(value) && isHead(value["~testurio"]);
}

function checkContract({ kind, name }: Record<string, unknown>, { contract, type, version }: Head): void {
	const details = {
		componentType: kind,
		component: name,
		madeBy: version,
		contract,
		version: VERSION,
		known: CONTRACT,
	};
	// A built-in component brings its own code, so it has to fit exactly
	if (type === "class" && version !== VERSION) throw createError("ERR_OTHER_COPY", details);
	if (contract !== CONTRACT) throw createError("ERR_MODULE_CONTRACT", details);
}

/** Throws when this version cannot run it, or what withSteps() has added steps to */
export function resolveComponent(value: object): Resolved {
	const part = partOf(value);
	if (part?.type === "steps") {
		const base = resolveComponent(part.base);
		const known = made.get(part) ?? new WeakMap<ITestCaseContext, object>();
		made.set(part, known);
		const steps = (context: ITestCaseContext) => {
			const given = stepsObject(base.steps(context));
			const all = known.get(context) ?? extended(given, stepsObject(part.more(given), "withSteps()"));
			known.set(context, all);
			return all;
		};
		return { component: base.component, steps };
	}
	if (part?.type === "component") {
		const component = running.get(part) ?? new KitComponent(part.definition, part.holder);
		running.set(part, component);
		return { component, steps: (context) => component.createStepBuilder(context) };
	}
	if (!isRunning(value))
		throw createError("ERR_INVALID_ARGUMENT", {
			method: "use",
			owner: "test",
			argument: "component",
			expected: "a component",
			received: "something else",
		});
	return { component: value, steps: (context) => value.createStepBuilder(context) };
}
/** scenario() and test.use() have refused everything else before */
const isRunning = (value: object): value is RunningComponent =>
	"createStepBuilder" in value && typeof value.createStepBuilder === "function";
