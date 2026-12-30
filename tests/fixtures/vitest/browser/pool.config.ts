import { mergeConfig } from "vitest/config";
import base from "../vitest.config";

/** The variable POOL: "forks" or "threads" */
export default mergeConfig(base, { test: { pool: process.env.POOL } });
