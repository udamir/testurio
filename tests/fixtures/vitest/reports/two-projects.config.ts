/** The same files in two projects */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config";

const project = (name: string) => ({ extends: true as const, test: { name } });

export default mergeConfig(base, defineConfig({ test: { projects: [project("one"), project("two")] } }));
