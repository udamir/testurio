/**
 * Processes of a browser that a test has started.
 */

import { execFileSync } from "node:child_process";

/** Those below `parent`, and nothing else */
export function browsersBelow(parent = process.pid): number[] {
	const table = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 2 ** 26 })
		.split("\n")
		.map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [])
		.map(([, pid, ppid, command = ""]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
	const below = (pid: number): typeof table =>
		table.filter(({ ppid }) => ppid === pid).flatMap((child) => [child, ...below(child.pid)]);
	return below(parent)
		.filter(({ command }) => /chrom|headless_shell/i.test(command))
		.map(({ pid }) => pid);
}

export function isAlive(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}
