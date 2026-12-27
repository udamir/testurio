import { scenarioTest } from "@testurio/vitest";
import { service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
// @ts-expect-error - nor one that returns a promise
test.describe("Checkout", () => Promise.reject(new Error("swallowed on purpose")));
