import { expect, it, vi } from "vitest";
import { shared } from "./state";

vi.mock("./state", () => ({ shared: { owner: "b" } }));

it("file b has its own mock and its own globals", () => {
	expect(shared.owner).toBe("b");
	expect(Reflect.get(globalThis, "seen")).toBeUndefined();
	Reflect.set(globalThis, "seen", "b");
});
