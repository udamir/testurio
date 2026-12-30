import type { Page } from "playwright";
import type { ElementFinder, PageDefinition, PagePath, RoleFinder } from "./types.js";

/**
 * Describe a page once, for all tests: its path and its elements, found with the locators of Playwright.
 * A part that many pages have, for example a header, has no path.
 *
 * @example
 * ```typescript
 * const checkout = definePage({
 *   path: "/checkout",
 *   elements: {
 *     amount: (page) => page.getByLabel("Amount"),
 *     pay: role("button", { name: "Pay" }),
 *     row: (page, id: string) => page.getByTestId(`row-${id}`),
 *   },
 * });
 * ```
 */
export function definePage<const P extends PagePath, E extends Record<string, ElementFinder>>(page: {
	path: P;
	elements: E;
}): PageDefinition<P, E>;
export function definePage<E extends Record<string, ElementFinder>>(page: {
	elements: E;
}): PageDefinition<undefined, E>;
export function definePage<E extends Record<string, ElementFinder>>({
	path,
	elements,
}: {
	path?: PagePath;
	elements: E;
}): PageDefinition<PagePath | undefined, E> {
	return { path, elements };
}

type RoleArguments = Parameters<Page["getByRole"]>;

/** An element by its role and name. Actions that its role cannot do are compile errors. */
export function role<const R extends RoleArguments[0]>(name: R, options?: RoleArguments[1]): RoleFinder<R> {
	return Object.assign((page: Page) => page.getByRole(name, options), { role: name });
}
