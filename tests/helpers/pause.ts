/**
 * Lets time pass between two steps of a test case.
 */

import { DataSource, type TestCaseBuilder } from "testurio";
import { generateId } from "testurio/internal";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

export function pause(test: TestCaseBuilder, ms: number): void {
	const clock = test.use(new DataSource(generateId("clock_"), { adapter: createFakeAdapter() }));
	clock.exec(`let ${ms} ms pass`, () => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}
