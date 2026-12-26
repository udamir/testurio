/**
 * The options of each TesturioReporter, for `testurio run`: it prints instead of the one in vitest.config.ts.
 */

import type { TesturioReporterOptions } from "./reporter";

export const reporterOptions = new WeakMap<object, TesturioReporterOptions>();
