import { it } from "vitest";

it("Passes, but leaves an error behind", async () => {
	setTimeout(() => Promise.reject(new Error("Nobody has caught this")));
	await new Promise((resolve) => setTimeout(resolve, 50));
});
