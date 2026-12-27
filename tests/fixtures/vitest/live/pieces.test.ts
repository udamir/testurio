/** Texts that a test writes in pieces, without `console` */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

describe("Pieces", () => {
	const s = service("pieces");
	const test = scenarioTest({ components: s.components });
	const during = async () => {
		for (let count = 1; count <= 8; count++) {
			process.stdout.write(".");
			await pause(150)();
		}
		process.stdout.write("done\n");
		for (let count = 1; count <= 5; count++) {
			process.stdout.write(`\rprogress ${count}`);
			await pause(150)();
		}
	};
	test("Writes", s.work("writes", { during }));
});
