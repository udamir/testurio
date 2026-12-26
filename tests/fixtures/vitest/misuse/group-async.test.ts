import { scenarioTest } from "@testurio/vitest";
import { service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
// @ts-expect-error - an async function is not allowed
test.describe("Checkout", async () => {});
