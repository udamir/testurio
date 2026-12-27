/**
 * The Vitest that packages/vitest finds. pnpm may install the same version twice, because of different versions of its
 * peers. Then a process with the other one does not know the tests of the built package.
 */

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(path.resolve(import.meta.dirname, "../../../packages/vitest/package.json"));

export const { createVitest }: typeof import("vitest/node") = await import(
	pathToFileURL(require.resolve("vitest/node")).href
);
