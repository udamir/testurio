/**
 * The ports of the tests themselves.
 */

import { once } from "node:events";
import { createServer } from "node:net";
import { expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { runScript } from "../helpers/run-script";

it("gives every call another port, also at the same time and for more than one block", async () => {
	const ports = await Promise.all(Array.from({ length: 250 }, getFreePort));
	expect(new Set(ports).size).toBe(250);
});

it("never touches a port again that it has given away", async () => {
	const failures: unknown[] = [];
	await Promise.all(
		Array.from({ length: 40 }, async () => {
			const server = createServer().on("error", (error) => failures.push(error));
			server.listen(await getFreePort(), "127.0.0.1");
			await Promise.race([once(server, "listening"), once(server, "error")]);
			server.close();
		})
	);
	expect(failures).toEqual([]);
});

it("gives processes that run at the same time different ports", async () => {
	// They inherit VITEST_WORKER_ID, so all of them start with the same block
	const outputs = await Promise.all(Array.from({ length: 6 }, () => runScript("free-ports", [])));
	const ports = outputs.flatMap(({ stdout }): number[] => JSON.parse(stdout));
	expect(ports).toHaveLength(180);
	expect(new Set(ports).size).toBe(180);
});
