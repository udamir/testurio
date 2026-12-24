/**
 * Allure Reporter Types
 */

import type { Label } from "allure-js-commons";

/**
 * Allure reporter options
 */
export interface AllureReporterOptions {
	/** Output directory (default: "allure-results") */
	resultsDir?: string;

	/** Environment info to include. The values of fields such as `API_TOKEN` are written as `***`. */
	environmentInfo?: Record<string, string>;

	/** Default labels for all tests */
	labels?: Label[];

	/** Categories definition file path */
	categories?: string;

	/** URL pattern for TMS links (use {id} placeholder) */
	tmsUrlPattern?: string;

	/** URL pattern for issue links (use {id} placeholder) */
	issueUrlPattern?: string;

	/** Default epic for all tests */
	defaultEpic?: string;

	/** Default feature for all tests */
	defaultFeature?: string;

	/**
	 * Attach the payloads of the steps (default: false).
	 *
	 * `true`, `"attachments"` and `"both"` do the same: every payload is written as a file of its own, a
	 * string as text, bytes as they are, everything else as JSON. Secrets are replaced by `***`.
	 */
	includePayloads?: boolean | "attachments" | "both";
}
