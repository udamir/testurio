/**
 * A server in a process of its own, so that the numbers of the client do not contain it.
 */

import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

export interface PeerArgs {
	protocol: "http" | "ws";
	/** Bytes in the answer to a GET request */
	size?: number;
}

export async function startPeer(args: PeerArgs) {
	const child = fork(join(import.meta.dirname, "peer-worker.ts"), [JSON.stringify(args)]);
	const failure = once(child, "exit").then(([code]) => {
		throw new Error(`the server process ended with code ${code}`);
	});
	failure.catch(() => {});
	const nextNumber = async (): Promise<number> => {
		const [message] = await Promise.race([once(child, "message"), failure]);
		return message;
	};
	const port = await nextNumber();
	return {
		port,
		/** CPU time in microseconds since the start */
		async cpu(): Promise<number> {
			child.send("cpu");
			return nextNumber();
		},
		stop: () => child.kill(),
	};
}

/** About `size` bytes as JSON */
export function bodyOf(size: number): { items: unknown[] } {
	const items: unknown[] = [];
	for (let i = 0, length = 0; length < size; i++) {
		const user = { id: i, name: `User ${i}`, email: `u${i}@example.com`, tags: ["a", "b"] };
		items.push(user);
		length += JSON.stringify(user).length + 1;
	}
	return { items };
}
