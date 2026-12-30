/**
 * Where the options of a method of Playwright stand, to give it the signal of the step.
 */

/** How many values stand before the options. tests/types/browser compares the list with Playwright. */
export const VALUES_BEFORE_OPTIONS = {
	ariaSnapshot: 0,
	blur: 0,
	boundingBox: 0,
	check: 0,
	clear: 0,
	click: 0,
	dblclick: 0,
	focus: 0,
	hover: 0,
	innerHTML: 0,
	innerText: 0,
	inputValue: 0,
	scrollIntoViewIfNeeded: 0,
	selectText: 0,
	tap: 0,
	textContent: 0,
	uncheck: 0,
	waitFor: 0,
	drop: 1,
	fill: 1,
	getAttribute: 1,
	press: 1,
	pressSequentially: 1,
	selectOption: 1,
	setChecked: 1,
	setInputFiles: 1,
	dispatchEvent: 2,
	toBeAttached: 0,
	toBeChecked: 0,
	toBeDisabled: 0,
	toBeEditable: 0,
	toBeEmpty: 0,
	toBeEnabled: 0,
	toBeFocused: 0,
	toBeHidden: 0,
	toBeInViewport: 0,
	toBeVisible: 0,
	toContainClass: 1,
	toContainText: 1,
	toHaveAccessibleDescription: 1,
	toHaveAccessibleErrorMessage: 1,
	toHaveAccessibleName: 1,
	toHaveClass: 1,
	toHaveCount: 1,
	toHaveId: 1,
	toHaveRole: 1,
	toHaveText: 1,
	toHaveValue: 1,
	toHaveValues: 1,
	toHaveTitle: 1,
	toHaveURL: 1,
	toHaveAttribute: 2,
	toHaveCSS: 2,
} as const;

const PLACES: ReadonlyMap<string, number> = new Map(Object.entries(VALUES_BEFORE_OPTIONS));

export function isOptions(value: unknown): value is object {
	return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof RegExp);
}

/**
 * The arguments with the signal of the step in the options, so that the end of a test case ends an action at once.
 * A signal of the user is joined. A method that is newer than the list works too, it ends at its limit only.
 */
export function withSignal(method: string, args: readonly unknown[], signal: AbortSignal): readonly unknown[] {
	// The second signature: toHaveAttribute(name, options)
	const isShort = method === "toHaveAttribute" && (args.length < 2 || isOptions(args[1]));
	const place = isShort ? 1 : PLACES.get(method);
	if (place === undefined || args.length > place + 1) return args;
	const options = args[place];
	if (options !== undefined && !isOptions(options)) return args;
	const own: unknown = options && Reflect.get(options, "signal");
	const joined = own instanceof AbortSignal ? AbortSignal.any([own, signal]) : signal;
	return [...Array.from({ length: place }, (_, index) => args[index]), { ...options, signal: joined }];
}
