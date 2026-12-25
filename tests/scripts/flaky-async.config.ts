import { resolve } from "node:path";
import base from "../../vitest.config";

/** The usual configuration without the containers of the global setup: these files do not need them. */
export default {
	...base,
	root: resolve(__dirname, "../.."),
	test: { ...base.test, globalSetup: [] },
};
