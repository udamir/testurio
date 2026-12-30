import type { BrowserContext, Page } from "playwright";
import type { PageWatch } from "./page-watch.js";

/** What one test case has in the browser; init() and stop() have one each */
export interface Session {
	/** Name of the test case, for its files */
	name: string;
	context: BrowserContext;
	page: Page;
	watch: PageWatch;
	/** The page was asked what has happened after the last step */
	isSettled?: boolean;
}
