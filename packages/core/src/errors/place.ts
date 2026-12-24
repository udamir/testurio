/**
 * The line of a message that tells where in the test it happened.
 */

import { setMessage } from "./testurio-error";

export interface TestPlace {
	testCase?: string;
	/** Number of the step, from 1 */
	step?: number;
	steps?: number;
	/** For example waitResponse("getUser") */
	stepName?: string;
	componentType?: string;
	component?: string;
	/** file:line:column */
	sourceLocation?: string;
}

/** Of the global registry, so that two copies of testurio do not both add a place */
const PLACE = Symbol.for("testurio.place");

function describePlace(place: TestPlace): string {
	const { testCase, step, steps, stepName, componentType, component, sourceLocation } = place;
	const number = step && `step ${step}${steps ? `/${steps}` : ""}`;
	return [
		testCase && `test case "${testCase}"`,
		[number, stepName].filter(Boolean).join(" "),
		[componentType, component && `"${component}"`].filter(Boolean).join(" "),
		sourceLocation,
	]
		.filter(Boolean)
		.join(", ");
}

/** Add the place to the message of any error, once. The first lines stay as they are. */
export function addPlace<E extends Error>(error: E, place: TestPlace): E {
	const text = describePlace(place);
	if (PLACE in error || !text) return error;
	try {
		Object.defineProperty(error, PLACE, { value: place });
		setMessage(error, `${error.message}\n  At: ${text}`);
	} catch {
		// A frozen error keeps its text
	}
	return error;
}
