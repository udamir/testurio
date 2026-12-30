/**
 * T-09: what the types refuse for a role, Playwright refuses in every form of HTML that has this role.
 * Needs a browser, as the tests of tests/integration/browser-*.
 */

import { type Browser, chromium, type Locator } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RefusedActions } from "../../packages/browser/src/types";
import { LAUNCH } from "../helpers/browser-site";

type Refused<R extends keyof RefusedActions> = Record<RefusedActions[R], (element: Locator) => Promise<unknown>>;

const fill = (element: Locator) => element.fill("10");
const clear = (element: Locator) => element.clear();
const typing = { fill, clear };
const ticking = {
	check: (element: Locator) => element.check(),
	uncheck: (element: Locator) => element.uncheck(),
	setChecked: (element: Locator) => element.setChecked(true),
};
const selectOption = (element: Locator) => element.selectOption("a");
const file = { name: "a", mimeType: "text/plain", buffer: Buffer.from("a") };

/** The types compare it with the table of the package */
const REFUSED: { [R in keyof RefusedActions]: Refused<R> } = {
	button: { ...typing, ...ticking, selectOption },
	link: {
		...ticking,
		selectOption,
		inputValue: (element) => element.inputValue(),
		setInputFiles: (element) => element.setInputFiles(file),
	},
	checkbox: { ...typing, selectOption },
	radio: { ...typing, selectOption },
};

const input = (type: string) => `<input type=${type}>`;
const NATIVE = {
	button: ["<button>a</button>", ...["submit", "button", "reset", "image"].map(input)],
	link: ['<a href="#">a</a>'],
	checkbox: [input("checkbox")],
	radio: [input("radio")],
};

const SIZE = 'style="display:inline-block;min-width:20px;min-height:20px"';
const FIELDS = ["<input>", "<input type=checkbox>", "<select><option>a</option></select>", "<input type=file>"];

function formsOf(role: keyof typeof NATIVE) {
	const editable = [
		NATIVE[role][0].replace(/^<(\w+)/, "<$1 contenteditable"),
		`<div role=${role} contenteditable ${SIZE}>a</div>`,
	];
	const others = [
		...NATIVE[role],
		`<div role=${role} ${SIZE}>a</div>`,
		...FIELDS.map((field) => `<label><span role=${role} ${SIZE}>a</span>${field}</label>`),
	];
	return { editable, others };
}

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch(LAUNCH);
});
afterAll(() => browser.close());

/** The forms that Playwright does not refuse. A limit that has passed is no refusal: the machine may be slow. */
async function accepted(role: keyof typeof NATIVE, act: (element: Locator) => Promise<unknown>, forms: string[]) {
	const page = await browser.newPage();
	page.setDefaultTimeout(5000);
	const works: string[] = [];
	for (const html of forms) {
		await page.setContent(html);
		const element = page.getByRole(role).first();
		expect(await element.count(), html).toBe(1);
		const refusal = await act(element).then(
			() => "",
			(error: Error) => error.message.split("\n")[0]
		);
		if (!refusal || refusal.includes("Timeout")) works.push(`${html} ${refusal}`);
	}
	await page.close();
	return works;
}

describe.each(["button", "link", "checkbox", "radio"] as const)("%s", (role) => {
	const { editable, others } = formsOf(role);

	it.concurrent.each(Object.entries(REFUSED[role]))("%s() works in no form", async (action, act) => {
		const isTyping = Object.hasOwn(typing, action);
		expect(await accepted(role, act, isTyping ? others : [...others, ...editable])).toEqual([]);
	});

	it.runIf(role !== "link").concurrent("typing works only when it is contenteditable, the one exception", async () => {
		expect(await accepted(role, fill, editable)).not.toEqual([]);
	});
});
