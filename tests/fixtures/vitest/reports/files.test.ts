/** A component that attaches files to the results. FILES_DIR: the folder in which it makes them. */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { Box, pngFile, textFile } from "../../../helpers/file-box";

const folder = process.env.FILES_DIR ?? "";
let logs = 0;

const box = () =>
	new Box("box", {
		onTestCaseFailed: () => [pngFile(folder)],
		onStepsEnded: () => [textFile(folder, `run-${++logs}.txt`)],
	});

describe("Files", () => {
	const files = box();
	const test = scenarioTest({ components: [files] });
	test("Passes", (t) => {
		t.use(files).run("works");
	});
	test("Fails", (t) => {
		t.use(files).run("breaks", () => {
			throw new Error("stuck");
		});
	});
});

describe("Flow", () => {
	const files = box();
	const test = scenarioTest({ components: [files] });
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("Log in", (t) => {
			t.use(files).run("logs in");
		});
		test("Pay", (t) => {
			t.use(files).run("pays");
		});
	});
});
