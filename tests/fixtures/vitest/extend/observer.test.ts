/** A component of testurio/extend that only looks at failures, in scenarioTest(). One test has to fail */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { scenarioTest } from "@testurio/vitest";
import { defineComponent, moduleError } from "testurio/extend";
import { describe } from "vitest";

const page = defineComponent({
	kind: "Page",
	name: "page",
	steps: (make) => ({
		click: (name: string) =>
			make.action(name, () => {
				if (name === "missing") throw moduleError("page/NO_ELEMENT", `There is no "${name}".`);
			}),
	}),
});
/** Has no steps, only looks at what fails */
const logs = defineComponent({
	kind: "Logs",
	name: "logs",
	role: "resource",
	steps: () => ({}),
	testCaseFailed: ({ testCase, attach, warn }) => {
		const file = path.join(String(process.env.FILES_DIR), "lines.log");
		writeFileSync(file, "lines of the container");
		attach({ name: `Logs of ${testCase.name}`, contentType: "text/plain", path: file });
		warn("logs/SHORT", "only the last lines.");
	},
});

describe("Observer", () => {
	const test = scenarioTest({ components: [page, logs] });
	test("passes", (t) => {
		t.use(page).click("pay");
	});
	test("fails", (t) => {
		t.use(page).click("missing");
	});
});
