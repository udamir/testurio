/** For browser-warnings: a page that throws in init and in stop */

import { type ScenarioTestConfig, scenarioTest } from "@testurio/vitest";
import type { TestCaseBuilder } from "testurio";
import { describe } from "vitest";
import { newBrowser } from "../../../helpers/browser-site";

const browser = newBrowser(() => ({ port: 1 }));

const throws = (text: string) => (t: TestCaseBuilder) => {
	t.use(browser).run("throws", ({ page }) =>
		page.evaluate(`void setTimeout(() => { throw new Error("${text}"); }, 0)`)
	);
};

const phases = (config: Partial<ScenarioTestConfig> = {}) =>
	scenarioTest({ components: [browser], init: throws("in init"), stop: throws("in stop"), ...config });

describe("Green", () => {
	const test = phases();
	test("Works", (t) => {
		t.use(browser).run("works", () => {});
	});
});

describe("Strict", () => {
	const test = phases({ failOnWarnings: true });
	test("Works too", (t) => {
		t.use(browser).run("works", () => {});
	});
});
