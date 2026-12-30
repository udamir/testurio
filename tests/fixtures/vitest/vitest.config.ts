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
	// On macOS the service of the system for changes of files can block Vite for a minute, at the start and at the end
	server: { watch: process.env.POLL_WATCH ? { usePolling: true, interval: 300 } : {} },
	test: {
		watch: false,
		// As an installed package: it is loaded by Node itself
		server: { deps: { external: isBuilt ? [/[\\/]packages[\\/][\w-]+[\\/]dist[\\/]/] : [] } },
	},
	resolve: {
		alias: {
			"testurio/internal": code("core", "internal"),
			"testurio/extend": code("core", "extend"),
			testurio: code("core"),
			"@testurio/adapter-rabbitmq": code("adapter-rabbitmq"),
			"@testurio/browser": code("browser"),
			"@testurio/protocol-grpc": code("protocol-grpc"),
			"@testurio/protocol-tcp": code("protocol-tcp"),
			"@testurio/protocol-ws": code("protocol-ws"),
			"@testurio/reporter-allure": code("reporter-allure"),
			"@testurio/vitest/reporter": code("vitest", "reporter"),
			"@testurio/vitest": code("vitest"),
		},
	},
});
