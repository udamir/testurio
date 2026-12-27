/** Test cases at the same time that write to the terminal */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

const step = pause(300);

/** What each test case prints while it runs */
const PRINTS = {
	"Prints lines": async () => {
		for (let index = 1; index <= 3; index++) {
			console.log(`line ${index}`);
			await step();
		}
	},
	"Prints an error": async () => {
		await step();
		console.error("an error of the test");
		await step();
	},
	"Prints no line end": async () => {
		await step();
		process.stdout.write("no line end");
		await step();
		process.stderr.write("an error without console\n");
		await step();
	},
	"Prints a lot": async () => {
		await step();
		for (let index = 1; index <= 500; index++) console.log(`row ${index}`);
		await step();
	},
};

describe("Printing", () => {
	const s = service("printing");
	const test = scenarioTest({ components: s.components, concurrent: true });
	for (const [name, during] of Object.entries(PRINTS)) test(name, s.work(name, { during }));
});
