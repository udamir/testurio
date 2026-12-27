/** A file that does not load */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../../lib";
import { has } from "./words";

if (has("load")) throw new Error("no config", { cause: new Error("refused, password=s3cret") });
if (has("color")) throw new Error("\u001b[31m[PARSE_ERROR]\u001b[0m Unexpected token");
if (has("exit")) process.exit(3);
if (has("kill")) process.kill(process.pid, "SIGKILL");

describe("Loaded", () => {
	const s = service("loaded");
	const test = scenarioTest({ components: s.components });
	test("Passes", s.work("loaded"));
});
