/**
 * What the processes with tests tell `testurio run` about components with `lifetime: "run"`. These stop after the end
 * of the run, when Vitest may not hear of an error or of the end of the process any more. So it is a file, one JSON
 * text for each line.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { threadId } from "node:worker_threads";
import { isObject } from "testurio/internal";

export type KeptEvent =
	/** The component starts */
	| { type: "start"; component: string }
	/** All have stopped. `errors` are the texts of what went wrong. */
	| { type: "stopped"; errors: readonly string[] };

export function writeKeptEvent(file: string | undefined, event: KeptEvent): void {
	if (file) appendFileSync(file, `${JSON.stringify({ ...event, pid: process.pid, thread: threadId })}\n`);
}

export interface KeptState {
	errors: string[];
	/** Processes or threads whose components have not stopped yet */
	running: Array<{ pid: number; components: string[] }>;
}

export function readKeptState(file: string): KeptState {
	const running = new Map<string, KeptState["running"][number]>();
	const errors: string[] = [];
	const text = existsSync(file) ? readFileSync(file, "utf8") : "";
	for (const line of text.split("\n").slice(0, -1)) {
		const event: unknown = JSON.parse(line);
		if (!isObject(event)) continue;
		const key = `${event.pid} ${event.thread}`;
		if (event.type === "start") {
			const worker = running.get(key) ?? { pid: Number(event.pid), components: [] };
			worker.components.push(String(event.component));
			running.set(key, worker);
		} else {
			running.delete(key);
			if (Array.isArray(event.errors)) errors.push(...event.errors.map(String));
		}
	}
	return { errors, running: [...running.values()] };
}
