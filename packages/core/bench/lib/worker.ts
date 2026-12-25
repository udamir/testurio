/**
 * What the worker processes share: arguments, result and measuring.
 */

import type { Address, DataSourceAdapter, TestResult } from "testurio";
import type { Metrics } from "./results.ts";

/** Starts the line with the result */
export const MARK = "@@bench ";
export const HOST = "127.0.0.1";
export const ANY_PORT = { host: HOST, port: 0 };

/** Of a server that listens on a free port; known after its start */
export function addressOf(server: { readonly address: Address | undefined }): () => Address {
	return () => {
		if (!server.address) throw new Error("the server has no address");
		return server.address;
	};
}

/** Arguments of this worker, given as JSON by the runner */
export function workerArgs<T>(): T {
	return JSON.parse(process.argv[2] ?? "{}");
}

export function emit(metrics: Metrics): void {
	process.stdout.write(`\n${MARK}${JSON.stringify(metrics)}\n`);
}

export function firstError({ error, testCases }: TestResult): string | undefined {
	return error ?? testCases.find(({ passed }) => !passed)?.error;
}

export function assertPassed(result: TestResult): void {
	if (!result.passed) throw new Error(firstError(result) ?? "the scenario failed");
}

/** For steps without network */
export const noDatabase: DataSourceAdapter<number> = {
	type: "none",
	config: undefined,
	init: async () => {},
	dispose: async () => {},
	getClient: () => 1,
	isConnected: () => true,
	on: () => () => {},
};

/** Microseconds */
export function cpuSince(start: NodeJS.CpuUsage): number {
	const { user, system } = process.cpuUsage(start);
	return user + system;
}

/** Bytes in use after a garbage collection */
export async function heapUsed(): Promise<number> {
	for (let i = 0; i < 4; i++) {
		globalThis.gc?.();
		await new Promise((resolve) => setImmediate(resolve));
	}
	return process.memoryUsage().heapUsed;
}

export function openSockets(): number {
	return process.getActiveResourcesInfo().filter((name) => /^(TCP|TLS)/.test(name)).length;
}

/** Makes `total` calls, `concurrency` of them at a time, each caller waiting for its answer */
export async function closedLoop(call: () => Promise<unknown>, concurrency: number, total: number): Promise<Metrics> {
	const times: number[] = [];
	let started = 0;
	const [cpu, start] = [process.cpuUsage(), performance.now()];
	await Promise.all(
		Array.from({ length: concurrency }, async () => {
			while (started++ < total) {
				const sent = performance.now();
				await call();
				times.push(performance.now() - sent);
			}
		})
	);
	const ms = performance.now() - start;
	const cpuUs = cpuSince(cpu) / total;
	times.sort((a, b) => a - b);
	const percentile = (share: number) => times[Math.floor(share * (times.length - 1))];
	return { perSecond: total / (ms / 1000), p50Ms: percentile(0.5), p99Ms: percentile(0.99), cpuUs };
}
