import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { record, service } from "../../lib";

describe("Handlers 1", () => {
	const s = service("s");
	const test = scenarioTest({ components: s.components });
	const count = () =>
		record(`handlers ${process.listeners("SIGINT").filter(({ name }) => /testurio/i.test(name)).length}`);
	test("Counts", s.work("1", { during: count }));
});
