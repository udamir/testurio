/** One worker and no isolation, but still more than one process */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

const kept = (name: string) => `kept/${name}.test.ts`;
const shared = (name: string, include: string[]) => ({
	extends: true as const,
	test: { name, include, isolate: false },
});

const SETTINGS = {
	"two-shared": { projects: [shared("one", [kept("a")]), shared("two", [kept("b")])] },
	environment: {
		environment: "./environments/own.ts",
		isolate: false,
		include: [kept("a"), "environments/other.test.ts"],
	},
	options: { isolate: false, include: [kept("a"), "environments/options.test.ts"] },
	"same-options": { isolate: false, include: ["environments/options*.test.ts"] },
};

const isKnown = (name: string): name is keyof typeof SETTINGS => name in SETTINGS;
const { PROJECTS = "" } = process.env;

export default mergeConfig(
	base,
	defineConfig({ test: { fileParallelism: false, ...(isKnown(PROJECTS) ? SETTINGS[PROJECTS] : {}) } })
);
