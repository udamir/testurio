/**
 * Runs the files of this folder in a process of its own, for the tests of @testurio/vitest.
 * With TESTURIO_DIST=1 they use the built packages.
 */

import path from "node:path";
import { defineConfig } from "vitest/config";

const packages = path.resolve(import.meta.dirname, "../../../packages");
const isBuilt = process.env.TESTURIO_DIST === "1";
const code = (folder: string, name = "index") =>
	path.join(packages, folder, isBuilt ? `dist/${name}.${folder === "vitest" ? "js" : "mjs"}` : `src/${name}.ts`);

export default defineConfig({
	root: import.meta.dirname,
	test: {
		watch: false,
		// As an installed package: it is loaded by Node itself
		server: { deps: { external: isBuilt ? [/[\\/]packages[\\/][\w-]+[\\/]dist[\\/]/] : [] } },
	},
	resolve: {
		alias: {
			"testurio/internal": code("core", "internal"),
			testurio: code("core"),
			"@testurio/adapter-rabbitmq": code("adapter-rabbitmq"),
			"@testurio/protocol-grpc": code("protocol-grpc"),
			"@testurio/protocol-tcp": code("protocol-tcp"),
			"@testurio/protocol-ws": code("protocol-ws"),
			"@testurio/reporter-allure": code("reporter-allure"),
			"@testurio/vitest/reporter": code("vitest", "reporter"),
			"@testurio/vitest": code("vitest"),
		},
	},
});
