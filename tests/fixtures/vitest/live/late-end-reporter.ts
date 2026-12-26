/** The live part stays for a moment when all tests have ended */

import { setTimeout as pause } from "node:timers/promises";
import TesturioReporter from "@testurio/vitest/reporter";

export default class extends TesturioReporter {
	override async onTestRunEnd(...run: Parameters<TesturioReporter["onTestRunEnd"]>): Promise<void> {
		await pause(400);
		await super.onTestRunEnd(...run);
	}
}
