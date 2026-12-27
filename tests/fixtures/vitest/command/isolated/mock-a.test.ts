import { expect, it, vi } from "vitest";
import { shared } from "./state";

vi.mock("./state", () => ({ shared: { owner: "a" } }));

it("file a has its own mock and its own globals", () => {
	expect(shared.owner).toBe("a");
	expect(Reflect.get(globalThis, "seen")).toBeUndefined();
	Reflect.set(globalThis, "seen", "a");
});
