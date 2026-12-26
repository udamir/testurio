/**
 * Watch mode that asks for changes of files itself. Otherwise Vitest on macOS starts only when the service of the
 * system for changes of files has answered, and a busy one needs 20 seconds and more for it.
 */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config";

export default mergeConfig(base, defineConfig({ server: { watch: { usePolling: true } } }));
