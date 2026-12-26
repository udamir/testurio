import { service } from "../lib";

export const proxy = service("run", {
	lifetime: "run",
	stopError: process.env.STOP_ERROR === "run" ? "still in use" : undefined,
});
export const db = service("file", {
	lifetime: "file",
	stopError: process.env.STOP_ERROR === "file" ? "still in use" : undefined,
});
