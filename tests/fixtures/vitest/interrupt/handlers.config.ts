/** Handlers of the user for signals, added at different moments before the tests start */

import { mergeConfig } from "vitest/config";
import type { Vite } from "vitest/node";
import { record } from "../record";
import base from "../vitest.config";

function on(place: string): void {
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => record(`handler ${place}`));
}

on("config");
const plugin: Vite.Plugin = {
	name: "handlers",
	configResolved: () => on("configResolved"),
	configureServer: () => on("configureServer"),
};

export default mergeConfig(base, {
	root: `${import.meta.dirname}/..`,
	plugins: [{ ...plugin, configureVitest: () => on("configureVitest") }],
	test: { reporters: [{ onInit: () => on("onInit") }] },
});
