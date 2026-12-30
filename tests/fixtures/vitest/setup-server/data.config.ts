import { mergeConfig } from "vitest/config";
import base from "../vitest.config";

export default mergeConfig(base, {
	root: `${import.meta.dirname}/..`,
	test: {
		globalSetup: `${import.meta.dirname}/data-setup.ts`,
		teardownTimeout: Number(process.env.LIMIT ?? 10_000),
	},
});
