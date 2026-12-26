/** `@testurio/vitest/run`, only for `testurio run` of @testurio/cli */

import { version } from "vitest/node";
import type { RunFlags, RunResult, RunSettings, RunTestsOptions } from "./command-run";
import { checkVersion } from "./version";

/** @internal */
export type { RunFlags, RunResult, RunSettings, RunTestsOptions };

/**
 * Runs the tests.
 *
 * @internal
 */
export async function runTests(options: RunTestsOptions): Promise<RunResult> {
	checkVersion(version);
	// Another version does not have all names that this one imports
	const command = await import("./command-run");
	return command.runTests(options);
}
