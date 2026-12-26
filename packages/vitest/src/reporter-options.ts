/**
 * What `testurio run` reads and changes in each TesturioReporter, also in one of a class that extends it.
 */

import type { TestSpecification } from "vitest/node";
import type { TesturioReporterOptions } from "./reporter";

export interface ReporterState {
	options: TesturioReporterOptions;
	/** Runs before the reporter does something for a run */
	beforeTests?: (specifications: readonly TestSpecification[]) => Promise<void>;
}

export const reporterStates = new WeakMap<object, ReporterState>();
