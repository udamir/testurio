import { scenarioTest } from "@testurio/vitest";
import { db } from "../components";

const test = scenarioTest({ components: db.components });
test("two", db.work("broken b"));
