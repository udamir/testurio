/**
 * A mock server and its client, and a record of what happens in which order.
 */

import { appendFileSync } from "node:fs";
import { Client, HttpProtocol, type Lifetime, Server, type TestCaseBuilder } from "testurio";

/** The tests read these lines with run-vitest.ts */
export function record(event: string): void {
	if (process.env.RECORD) appendFileSync(process.env.RECORD, `${JSON.stringify({ event, pid: process.pid })}\n`);
}

interface WorkApi {
	work: {
		request: { method: "POST"; path: "/work"; body: { label: string } };
		response: { code: 200 | 500; body: { label: string } };
	};
}

const WORK = { method: "POST", path: "/work" } as const;

export interface WorkOptions {
	/** Runs in the mock, between the events "begin" and "end" */
	during?: () => unknown;
	/** The check of the answer fails when it returns true */
	fails?: () => boolean;
}

export function service(name: string, { lifetime, stopError }: { lifetime?: Lifetime; stopError?: string } = {}) {
	const server = new Server(`${name} server`, {
		protocol: new HttpProtocol<WorkApi>(),
		listenAddress: { host: "127.0.0.1", port: 0 },
		lifetime,
	});
	const client = new Client(`${name} client`, {
		protocol: new HttpProtocol<WorkApi>(),
		targetAddress: () => server.address ?? { host: "127.0.0.1", port: 1 },
	});
	const [start, stop] = [server.start.bind(server), server.stop.bind(server)];
	server.start = async () => {
		await start();
		record(`start ${name}`);
	};
	server.stop = async () => {
		await stop();
		record(`stop ${name}`);
		if (stopError) throw new Error(stopError);
	};

	/** One request that the mock answers */
	const work = (label: string, { during, fails = () => false }: WorkOptions = {}) => {
		return (test: TestCaseBuilder): void => {
			const [api, mock] = [test.use(client), test.use(server)];
			api.request("work", { ...WORK, body: { label } });
			mock
				.onRequest("work", { ...WORK, matcher: (request) => request.body.label === label })
				.mockResponse(async ({ body }) => {
					record(`begin ${body.label}`);
					await during?.();
					record(`end ${body.label}`);
					return { code: 200, body };
				});
			const isWrong = fails();
			api.onResponse("work").assert(`${label} is done`, (response) => response.code === 200 && !isWrong);
		};
	};
	return { server, client, components: [server, client], work };
}

const meetings = new Map<string, { missing: number; done: PromiseWithResolvers<void> }>();

/** Resolves when `count` calls wait at the same time. It ends only when they really run together. */
export function meet(place: string, count: number): Promise<void> {
	const meeting = meetings.get(place) ?? { missing: count, done: Promise.withResolvers<void>() };
	meetings.set(place, meeting);
	if (--meeting.missing === 0) meeting.done.resolve();
	return meeting.done.promise;
}

/** True for the first `count` calls */
export function failing(count: number): () => boolean {
	let calls = 0;
	return () => ++calls <= count;
}
