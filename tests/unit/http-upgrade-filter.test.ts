import { expect, it } from "vitest";
import { canFilterUpgrades } from "../../packages/core/src/protocols/http/node-server";

it.each([
	["24.0.0", false],
	["24.8.1", false],
	["24.9.0", true],
	["25.0.0", true],
	["26.13.1", true],
])("T-28: Node %s passes a WebSocket on: %s", (version, expected) => {
	expect(canFilterUpgrades(version)).toBe(expected);
	expect(canFilterUpgrades()).toBe(true);
});
