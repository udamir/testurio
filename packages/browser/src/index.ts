/**
 * @testurio/browser
 *
 * Steps in a web page, on top of Playwright.
 *
 * @example
 * ```typescript
 * import { Browser, definePage, role } from "@testurio/browser";
 * import { testCase } from "testurio";
 *
 * const checkout = definePage({
 *   path: "/",
 *   elements: {
 *     amount: (page) => page.getByLabel("Amount"),
 *     pay: role("button", { name: "Pay" }),
 *     status: (page) => page.locator("#status"),
 *   },
 * });
 * const browser = new Browser("ui", { targetAddress: { host: "localhost", port: 3000 } });
 *
 * const pays = testCase("pays", (t) => {
 *   const ui = t.use(browser).page(checkout);
 *   ui.open().fill("amount", "10").click("pay");
 *   ui.expect("status").toHaveText("Paid");
 * });
 * ```
 */

export { Browser } from "./browser.component.js";
export { definePage, role } from "./define-page.js";
export type {
	AnsweredDialog,
	BrowserOptions,
	BrowserSteps,
	CheckedStep,
	DialogHook,
	DialogInfo,
	ElementChecks,
	ElementFinder,
	PageChecks,
	PageDefinition,
	PageErrorHook,
	PagePath,
	PageSteps,
	PageWithPath,
	ReadStep,
	Role,
	RoleFinder,
	RunStep,
	StepsOf,
	Tab,
} from "./types.js";
