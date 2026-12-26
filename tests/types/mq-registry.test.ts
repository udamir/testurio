/**
 * T-22: lists of adapters, each compiled as a program of its own with the sources of the packages.
 * tests/packages compiles them with the built packages.
 */

import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REGISTRIES } from "../helpers/mq-registry";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
/** Below temp/ of the repository, which git ignores */
const WORK_DIR = path.join(ROOT_DIR, "temp", `mq-registry-${process.pid}`);

beforeAll(() => mkdirSync(WORK_DIR, { recursive: true }));
afterAll(() => rmSync(WORK_DIR, { recursive: true, force: true }));

describe("MQAdapters", () => {
	it.each(Object.entries(REGISTRIES))("T-22: %s", { timeout: 60_000 }, async (name, files) => {
		const project = path.join(WORK_DIR, `${name}.json`);
		const include = files.map((file) => path.join(import.meta.dirname, "mq-registry", file));
		const config = { extends: path.join(ROOT_DIR, "tsconfig.json"), files: include, include: [] };
		writeFileSync(project, JSON.stringify(config));
		const tsc = path.join(ROOT_DIR, "node_modules/typescript/bin/tsc");
		const output = await promisify(execFile)(process.execPath, [tsc, "--project", project, "--pretty", "false"]).then(
			({ stdout }) => stdout,
			({ stdout }) => stdout
		);
		// An unused @ts-expect-error is an error too
		expect(output).toBe("");
	});
});
