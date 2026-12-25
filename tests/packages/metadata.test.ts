/**
 * package.json of the published packages.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const REPOSITORY = "git+https://github.com/udamir/testurio.git";

const folders = readdirSync(path.join(ROOT_DIR, "packages")).filter((name) =>
	existsSync(path.join(ROOT_DIR, "packages", name, "package.json"))
);

function manifestOf(folder: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path.join(ROOT_DIR, "packages", folder, "package.json"), "utf-8"));
}

function entry(name: string) {
	return {
		import: { types: `./dist/${name}.d.mts`, default: `./dist/${name}.mjs` },
		require: { types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` },
	};
}

describe("package.json", () => {
	it("T-PKG-03: there are 13 packages", () => {
		expect(folders).toHaveLength(13);
	});

	it.each(folders)("T-PKG-03: %s has everything that npm shows and Node needs", (folder) => {
		expect(manifestOf(folder)).toMatchObject({
			description: expect.stringMatching(/\w+/),
			keywords: expect.arrayContaining(["testing"]),
			license: "MIT",
			repository: { type: "git", url: REPOSITORY, directory: `packages/${folder}` },
			engines: { node: ">=24.0.0" },
			files: expect.arrayContaining(["dist"]),
			sideEffects: false,
		});
	});

	it.each(folders)("T-PKG-03: %s exports types for ES modules and for CommonJS", (folder) => {
		const expected =
			folder === "core" ? { ".": entry("index"), "./internal": entry("internal") } : { ".": entry("index") };
		expect(manifestOf(folder).exports).toEqual(expected);
	});

	it.each(folders)("T-PKG-03: %s does not install development tools", (folder) => {
		const { dependencies = {} } = manifestOf(folder);
		expect(dependencies).not.toHaveProperty("@biomejs/biome");
		expect(dependencies).not.toHaveProperty("typescript");
	});

	it.each(folders)("T-PKG-05: no script of %s changes package.json", (folder) => {
		const { scripts } = manifestOf(folder);
		expect(scripts).not.toHaveProperty("prepublish");
		expect(JSON.stringify(scripts)).not.toMatch(/pkg set|npm version|pnpm version/);
	});
});
