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
	it("T-PKG-03: there are 15 packages", () => {
		expect(folders).toHaveLength(15);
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

	it("T-55: vitest is a package for Vitest 5, which loads ES modules only", () => {
		const manifest = manifestOf("vitest");
		expect(manifest).toMatchObject({
			name: "@testurio/vitest",
			type: "module",
			exports: {
				// A CommonJS project gets the types of testurio for CommonJS: its classes differ from those for ES modules
				".": {
					types: { import: "./dist/index.d.ts", require: "./dist/require.d.ts" },
					default: "./dist/index.js",
				},
				"./reporter": {
					types: { import: "./dist/reporter.d.ts", require: "./dist/reporter.require.d.ts" },
					default: "./dist/reporter.js",
				},
				"./run": {
					types: { import: "./dist/run.d.ts", require: "./dist/run.require.d.ts" },
					default: "./dist/run.js",
				},
				"./package.json": "./package.json",
			},
			peerDependencies: { testurio: "workspace:^", vitest: "^5.1.2" },
		});
		// For the terminal. Exact versions: they draw what the tests compare
		const drawing = { "cli-cursor": "5.0.0", "cli-truncate": "6.2.1", "log-update": "8.0.0" };
		expect(manifest.dependencies).toEqual(drawing);
	});

	it("T-27: the browser brings no Playwright of its own, and the core knows nothing of it", () => {
		const { dependencies, peerDependencies, version } = manifestOf("browser");
		expect(dependencies).toBeUndefined();
		expect(peerDependencies).toEqual({ playwright: "^1.64.0", testurio: "workspace:^" });
		expect(version).toBe(manifestOf("core").version);
		expect(JSON.stringify(manifestOf("core"))).not.toContain("playwright");
	});

	it("T-64: the command line works without vitest", () => {
		const { peerDependencies, peerDependenciesMeta } = manifestOf("cli");
		expect(peerDependencies).toMatchObject({ "@testurio/vitest": "workspace:^", vitest: "^5.1.2" });
		expect(peerDependenciesMeta).toEqual({ "@testurio/vitest": { optional: true }, vitest: { optional: true } });
	});

	it.each(
		folders.filter((folder) => folder !== "vitest")
	)("T-PKG-03: %s exports types for ES modules and for CommonJS", (folder) => {
		const more = folder === "core" ? { "./internal": entry("internal"), "./extend": entry("extend") } : {};
		const expected = { ".": entry("index"), ...more };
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
