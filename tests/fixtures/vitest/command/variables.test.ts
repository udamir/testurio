import { it } from "vitest";
import { record } from "../lib";

it("Tells its variables", () => {
	for (const name of ["FIRST", "SECOND", "THIRD"]) record(`${name} ${process.env[name]}`);
});
