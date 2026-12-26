import { scenarioTest } from "@testurio/vitest";
import { record, service } from "../lib";

const kept = service("kept", { lifetime: "run" });

/** @param text - Of a changing file */
export function declare(text: string): void {
	const test = scenarioTest({ components: kept.components });
	test("Work", kept.work(text, { during: () => record(text), fails: () => text.startsWith("failing") }));
}
