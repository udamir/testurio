/** Scenarios that start and stop slowly, or not at all */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { record, service } from "../lib";
import { pause } from "./pause";

const wait = pause(600);

describe("Slow", () => {
	const s = service("slow");
	const [start, stop] = [s.server.start.bind(s.server), s.server.stop.bind(s.server)];
	s.server.start = () => wait().then(start);
	s.server.stop = () => stop().then(process.env.STOP ? pause(Number(process.env.STOP)) : wait);
	const test = scenarioTest({ components: s.components });
	test("Get user", s.work("get user", { during: pause(Number(process.env.PAUSE ?? 0)) }));
});

if (process.env.FAIL) {
	describe("No start", () => {
		const s = service("no start");
		s.server.start = async () => {
			await wait();
			throw new Error("port is busy");
		};
		const test = scenarioTest({ components: s.components });
		test("Get user", s.work("get user"));
		test("Create user", s.work("create user"));
	});

	describe("No stop", () => {
		const s = service("no stop", { stopError: "still in use" });
		const test = scenarioTest({ components: s.components, stop: () => record("cleanup") });
		test("Get user", s.work("get user"));
	});
}
