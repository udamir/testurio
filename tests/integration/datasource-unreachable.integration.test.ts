/**
 * Databases that cannot be reached. Every run has its own process, which has to end by itself.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DataSourceRunInput } from "../fixtures/scripts/datasource-run";
import { buildDataSourceScript, type DataSourceScript } from "../helpers/datasource-script";
import { getFreePort } from "../helpers/free-port";
import { startSilentServer } from "../helpers/tcp-peers";

let script: DataSourceScript;

beforeAll(async () => {
	script = await buildDataSourceScript();
});

afterAll(() => script?.remove());

const PASSWORD = "s3cret-p@ss";
const CONFIGS = {
	postgres: (host: string, port: number): DataSourceRunInput[] => [
		{ type: "postgres", config: { host, port, user: "u", password: PASSWORD, database: "d" } },
		{
			type: "postgres",
			config: { connectionString: `postgres://u:${encodeURIComponent(PASSWORD)}@${host}:${port}/d` },
		},
	],
	mongodb: (host: string, port: number): DataSourceRunInput[] => [
		{ type: "mongodb", config: { host, port, username: "u", password: PASSWORD, database: "d" } },
		{ type: "mongodb", config: { uri: `mongodb://u:${encodeURIComponent(PASSWORD)}@${host}:${port}/d` } },
	],
	clickhouse: (host: string, port: number): DataSourceRunInput[] => [
		{ type: "clickhouse", config: { host, port, username: "u", password: PASSWORD, database: "d" } },
		{ type: "clickhouse", config: { url: `http://u:${encodeURIComponent(PASSWORD)}@${host}:${port}` } },
	],
};

describe.each(["postgres", "mongodb", "clickhouse"] as const)("T-DS-04: %s", (type) => {
	it.each([
		["on a closed port", "127.0.0.1", "ECONNREFUSED"],
		["on an unknown host", "no-such-host.invalid", "ENOTFOUND"],
	])("%s fails with address and reason, and the process ends", async (_, host, reason) => {
		const port = await getFreePort();

		const outputs = await Promise.all(CONFIGS[type](host, port).map((input) => script.run(input)));

		for (const { passed, error, code, causes, inspected, elapsed, lag } of outputs) {
			expect(passed).toEqual([false]);
			expect(code).toBe("ERR_COMPONENT_START");
			expect(error).toContain(`DataSource "db" could not start on ${host}:${port}: `);
			expect(error).toContain(reason);
			expect(causes).toContain(reason);
			expect(inspected).not.toContain("s3cret");
			expect(elapsed).toBeLessThan(6000);
			expect(lag).toBeLessThan(1000);
		}
	});

	it("that accepts connections but never answers fails in time, and the process ends", async () => {
		const server = await startSilentServer();
		try {
			const { port } = server;

			const { error, code, inspected, elapsed, lag } = await script.run(CONFIGS[type]("127.0.0.1", port)[0]);

			expect(code).toBe("ERR_COMPONENT_START");
			expect(error).toContain(`DataSource "db" could not start on 127.0.0.1:${port}: `);
			expect(inspected).not.toContain("s3cret");
			expect(elapsed).toBeLessThan(6500);
			expect(lag).toBeLessThan(1000);
		} finally {
			await server.close();
		}
	});
});
