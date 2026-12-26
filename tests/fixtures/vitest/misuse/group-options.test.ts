import { scenarioTest } from "@testurio/vitest";
import { service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
// @ts-expect-error - only one of the two
test.describe("Checkout", { concurrent: true, stopOnFailure: true }, () => {});
