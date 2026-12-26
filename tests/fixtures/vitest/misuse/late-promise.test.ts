import { scenarioTest } from "@testurio/vitest";
import { it } from "vitest";
import { meet, service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
test("Good", s.work("good"));

// Nobody waits for it, and it ends while the tests run
meet("tests run", 2).then(() => test("Too late", s.work("late")));
it("runs", () => meet("tests run", 2));
