/** `@testurio/vitest/run`, only for `testurio run` of @testurio/cli */

import { version } from "vitest/node";
import type { RunFlags, RunSettings, RunTestsOptions } from "./command-run";
import { checkVersion } from "./version";

/** @internal */
export type { RunFlags, RunSettings, RunTestsOptions };

/**
 * Runs the tests and returns the exit code.
 *
 * @internal
 */
export async function runTests(options: RunTestsOptions): Promise<number> {
	checkVersion(version);
	// Another version does not have all names that this one imports
	const command = await import("./command-run");
	return command.runTests(options);
}
