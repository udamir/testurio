import { scenarioTest } from "@testurio/vitest";
import { it } from "vitest";
import { db, proxy } from "./components";

const test = scenarioTest({ components: [...proxy.components, ...db.components] });
test("proxy", proxy.work("file level"));
it("plain", () => {});
