/**
 * Config files for one test of `testurio run`.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { onTestFinished } from "vitest";
import { FIXTURES, TEMP } from "./run-vitest";

/** A folder that is gone after the test */
export function newFolder(files: Record<string, string> = {}): string {
	const folder = path.join(TEMP, `command-${randomUUID()}`);
	mkdirSync(folder, { recursive: true });
	for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
	onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
	return folder;
}

/** Path of a testurio.config.ts with this section `run` */
export function configFile(section: string, imports = ""): string {
	const text = `${imports}\nexport default { run: ${section} };\n`;
	return path.join(newFolder({ "testurio.config.ts": text }), "testurio.config.ts");
}

export const packageFile = (name: string) => pathToFileURL(path.join(FIXTURES, "../../../packages", name)).href;

/** A vitest.config.ts in this folder, which changes `base`. As in a project with one installed Vitest */
export function projectConfig(folder: string, changes: string): string {
	const packages = path.join(FIXTURES, "../../../packages");
	mkdirSync(path.join(folder, "node_modules/@testurio"), { recursive: true });
	for (const [name, target] of [
		["vitest", "vitest/node_modules/vitest"],
		["@testurio/vitest", "vitest"],
		["@testurio/reporter-allure", "reporter-allure"],
	]) {
		symlinkSync(path.join(packages, target), path.join(folder, "node_modules", name), "junction");
	}
	const file = path.join(folder, "vitest.config.ts");
	const text = `import { appendFileSync } from "node:fs";
import { DefaultReporter } from "vitest/node";
import { AllureReporter } from "@testurio/reporter-allure";
import { TesturioReporter } from "@testurio/vitest/reporter";
import base from ${JSON.stringify(path.join(FIXTURES, "vitest.config.ts"))};
const record = (event) =>
	appendFileSync(process.env.RECORD, JSON.stringify({ event, pid: process.pid }) + "\\n");
${changes}
export default base;
`;
	writeFileSync(file, text);
	return file;
}
