import { scenarioTest } from "@testurio/vitest";
import { service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
// @ts-expect-error - the function is missing
test.describe("Checkout", { stopOnFailure: true });
