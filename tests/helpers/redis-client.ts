/**
 * What another client does to the connections of a test.
 */

import type { Redis } from "ioredis";

/**
 * Cuts the connections with this name (option `name` of the adapters). Other tests use the same server, so
 * `CLIENT KILL TYPE pubsub` would cut theirs too.
 */
export async function cutConnections(admin: Redis, name: string): Promise<void> {
	const clients = String(await admin.client("LIST")).split("\n");
	for (const client of clients.filter((line) => line.includes(` name=${name} `))) {
		const [, id] = /^id=(\d+) /.exec(client) ?? [];
		if (/ cmd=p?subscribe/.test(client)) await admin.client("KILL", "ID", id);
	}
}
