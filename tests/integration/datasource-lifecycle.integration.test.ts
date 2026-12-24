/**
 * Postgres, MongoDB and ClickHouse in containers: refused logins, errors of queries, and the end of a run.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { ClickHouseAdapter, type ClickHouseAdapterConfig } from "@testurio/adapter-clickhouse";
import { MongoAdapter, type MongoAdapterConfig } from "@testurio/adapter-mongo";
import { PostgresAdapter, type PostgresAdapterConfig } from "@testurio/adapter-pg";
import { type Address, DataSource, scenario, type TestCaseBuilder, testCase } from "testurio";
import type { Component } from "testurio/internal";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	getClickHouseConfig,
	getMongoDBConfig,
	getPostgresConfig,
	isClickHouseAvailable,
	isMongoDBAvailable,
	isPostgresAvailable,
} from "../containers";
import type { DataSourceRunInput } from "../fixtures/scripts/datasource-run";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { buildDataSourceScript, type DataSourceScript } from "../helpers/datasource-script";
import { startForwarder } from "../helpers/tcp-peers";

const SECRET = "s3cret-pw";
let script: DataSourceScript;

beforeAll(async () => {
	script = await buildDataSourceScript();
});

afterAll(() => script?.remove());

async function runOne(component: Component, build: (test: TestCaseBuilder) => void) {
	const start = performance.now();
	const result = await scenario({ name: "s", components: [component] }).run(testCase("t", build));
	const { failure } = result.testCases[0];
	return {
		result,
		error: errorOf(result),
		code: failure?.code,
		inspected: inspect(result, { depth: 12, showHidden: true }),
		elapsed: performance.now() - start,
	};
}

describe.skipIf(!isPostgresAvailable())("PostgreSQL", () => {
	const config = (): PostgresAdapterConfig => {
		const { host, port, database, username, password } = getPostgresConfig();
		return { host, port, database, user: username, password };
	};
	const create = (changes: PostgresAdapterConfig = {}) =>
		new DataSource("db", { adapter: new PostgresAdapter({ ...config(), ...changes }) });

	it.each([
		["a wrong password", { password: SECRET }, 'password authentication failed for user "testuser"'],
		["an unknown database", { database: "nowhere" }, 'database "nowhere" does not exist'],
	])("T-DS-11: %s stops the run with the text of the server", async (_, changes, text) => {
		const { error, code, inspected } = await runOne(create(changes), () => {});

		expect(code).toBe("ERR_COMPONENT_START");
		expect(error).toContain(`DataSource "db" could not start on ${config().host}:${config().port}: ${text}`);
		expect(inspected).not.toContain("s3cret");
	});

	it("T-DS-11: an error of SQL has the text and the code of the server", async () => {
		const db = create();

		const { result, error, code } = await runOne(db, (test) => {
			test.use(db).exec("read orders", (pool) => pool.query("SELECT * FROM no_such_table"));
		});

		expect(code).toBe("ERR_HANDLER_THREW");
		expect(error).toContain('relation "no_such_table" does not exist');
		expect(error).toContain('exec("read orders")');
		expect(result.testCases[0].failure?.error).toHaveProperty("cause.code", "42P01");
	});

	it("T-DS-12: three runs pass and the process ends", async () => {
		const { passed, error, lag } = await script.run({ type: "postgres", config: config(), runs: 3 });

		expect(passed, error).toEqual([true, true, true]);
		expect(lag).toBeLessThan(1000);
	});

	it.each([
		["a query that hangs", (pool: ReturnType<PostgresAdapter["getClient"]>) => pool.query("SELECT pg_sleep(20)")],
		["a client that is not given back", (pool: ReturnType<PostgresAdapter["getClient"]>) => hold(pool.connect())],
	])("T-DS-12: %s does not hold up the end", async (_, call) => {
		const { host, port } = getPostgresConfig();
		const proxy = await startForwarder({ host, port });
		const db = create({ host: "127.0.0.1", port: proxy.port });

		const { code, error, elapsed } = await runOne(db, (test) => {
			test.use(db).exec("hang", call).timeout(200);
		});

		expect(code, error).toBe("ERR_STEP_TIMEOUT");
		expect(error).not.toContain("did not stop");
		// A stop that hangs would take 5 s alone
		expect(elapsed).toBeLessThan(5000);
		await expect.poll(() => proxy.open).toBe(0);
		expectCleanEnd(db);
		await proxy.close();
	});

	it("T-DS-12: a network that dies does not hold up the end", async () => {
		await endsOnDeadNetwork(getPostgresConfig(), ({ host, port }) => ({
			type: "postgres",
			config: { ...config(), host, port },
		}));
	});
});

describe.skipIf(!isMongoDBAvailable())("MongoDB", () => {
	const create = (changes: MongoAdapterConfig = {}) => {
		const { uri, database } = getMongoDBConfig();
		return new DataSource("db", { adapter: new MongoAdapter({ uri, database, ...changes }) });
	};
	const withLogin = () => getMongoDBConfig().uri.replace("mongodb://", `mongodb://user:${SECRET}@`);

	it("T-DS-11: a wrong password stops the run with the text of the server", async () => {
		const { host, port } = getMongoDBConfig();

		const { error, code, inspected, elapsed } = await runOne(create({ uri: withLogin() }), () => {});

		expect(code).toBe("ERR_COMPONENT_START");
		expect(error).toContain(`DataSource "db" could not start on ${host}:${port}: Authentication failed`);
		expect(inspected).not.toContain("s3cret");
		expect(elapsed).toBeLessThan(5000);
	});

	it("T-DS-11: an unknown database is empty, and a wrong command has the text of the server", async () => {
		const db = create({ database: "nowhere" });

		const { result, error, code } = await runOne(db, (test) => {
			test
				.use(db)
				.exec("count", (mongo) => mongo.collection("c").countDocuments())
				.assert((count) => count === 0);
			test.use(db).exec("wrong", (mongo) => mongo.command({ noSuchCommand: 1 }));
		});

		expect(result.testCases[0].steps.map(({ status }) => status)).toEqual(["passed", "broken"]);
		expect(code).toBe("ERR_HANDLER_THREW");
		expect(error).toContain("no such command");
		expect(result.testCases[0].failure?.error).toHaveProperty("cause.code", 59);
	});

	it("T-DS-12: three runs pass and the process ends", async () => {
		const { uri, database } = getMongoDBConfig();

		const { passed, error, lag } = await script.run({ type: "mongodb", config: { uri, database }, runs: 3 });

		expect(passed, error).toEqual([true, true, true]);
		expect(lag).toBeLessThan(1000);
	});

	it("T-DS-12: a query that hangs does not hold up the end", async () => {
		const db = create();

		const { code, error, elapsed } = await runOne(db, (test) => {
			test.use(db).exec("fill", (mongo) => mongo.collection("slow").insertOne({ n: 1 }));
			test
				.use(db)
				.exec("hang", (mongo) => mongo.collection("slow").findOne({ $where: "sleep(20000) || true" }))
				.timeout(200);
		});

		expect(code, error).toBe("ERR_STEP_TIMEOUT");
		expect(error).not.toContain("did not stop");
		// A stop that hangs would take 5 s alone
		expect(elapsed).toBeLessThan(5000);
	});

	it("T-DS-12: a network that dies does not hold up the end", async () => {
		await endsOnDeadNetwork(getMongoDBConfig(), ({ host, port }) => ({
			type: "mongodb",
			config: { uri: `mongodb://${host}:${port}/?directConnection=true` },
		}));
	});

	it("T-DS-12: connections that are opened while the network is dead do not hold up the end", async () => {
		await endsOnDeadNetwork(getMongoDBConfig(), ({ host, port }) => ({
			type: "mongodb",
			config: { uri: `mongodb://${host}:${port}/?directConnection=true` },
			queries: 5,
		}));
	});
});

describe.skipIf(!isClickHouseAvailable())("ClickHouse", () => {
	const config = (): ClickHouseAdapterConfig => {
		const { host, port, database, username, password } = getClickHouseConfig();
		return { host, port, database, username, password };
	};
	const create = (changes: ClickHouseAdapterConfig = {}) =>
		new DataSource("db", { adapter: new ClickHouseAdapter({ ...config(), ...changes }) });

	it.each([
		["a wrong password", { password: SECRET }, "Authentication failed"],
		["an unknown database", { database: "nowhere" }, "nowhere"],
	])("T-DS-11: %s stops the run with the text of the server", async (_, changes, text) => {
		const { error, code, inspected } = await runOne(create(changes), () => {});

		expect(code).toBe("ERR_COMPONENT_START");
		expect(error).toContain(`DataSource "db" could not start on ${config().host}:${config().port}: `);
		expect(error.split("\n")[0]).toContain(text);
		expect(inspected).not.toContain("s3cret");
	});

	it("T-DS-11: an error of SQL has the text and the code of the server", async () => {
		const db = create();

		const { result, error, code } = await runOne(db, (test) => {
			test.use(db).exec("read orders", (client) => client.query({ query: "SELECT * FROM no_such_table" }));
		});

		expect(code).toBe("ERR_HANDLER_THREW");
		expect(error).toContain("no_such_table");
		expect(error).toContain('exec("read orders")');
		expect(result.testCases[0].failure?.error).toHaveProperty("cause.code", "60");
	});

	it("T-DS-12: three runs pass and the process ends", async () => {
		const { passed, error, lag } = await script.run({ type: "clickhouse", config: config(), runs: 3 });

		expect(passed, error).toEqual([true, true, true]);
		expect(lag).toBeLessThan(1000);
	});

	it("T-DS-12: queries that hang do not hold up the end, also those that wait for a connection", async () => {
		const { host, port } = getClickHouseConfig();
		const proxy = await startForwarder({ host, port });
		const db = create({ host: "127.0.0.1", port: proxy.port, maxOpenConnections: 2 });
		const query = "SELECT sleepEachRow(1) FROM numbers(20) SETTINGS function_sleep_max_microseconds_per_block = 0";

		const { code, error, elapsed } = await runOne(db, (test) => {
			test
				.use(db)
				.exec("hang", (client) => Promise.all([1, 2, 3, 4, 5].map(() => client.query({ query }))))
				.timeout(200);
		});

		expect(code, error).toBe("ERR_STEP_TIMEOUT");
		expect(error).not.toContain("did not stop");
		// A stop that hangs would take 5 s alone
		expect(elapsed).toBeLessThan(5000);
		await expect.poll(() => proxy.open).toBe(0);
		await proxy.close();
	});

	it("T-DS-12: a network that dies does not hold up the end", async () => {
		await endsOnDeadNetwork(getClickHouseConfig(), ({ host, port }) => ({
			type: "clickhouse",
			config: { ...config(), host, port },
		}));
	});
});

/** Wait for something and then forever */
async function hold(work: Promise<unknown>): Promise<never> {
	await work;
	return new Promise<never>(() => {});
}

/** The database answers to the first query and then never again. The process has to end all the same. */
async function endsOnDeadNetwork(
	target: Address,
	createInput: (address: Address) => DataSourceRunInput
): Promise<void> {
	const proxy = await startForwarder(target);
	const control = createServer((_, response) => {
		proxy.freeze();
		response.end();
	});
	const controlPort = await new Promise<number>((resolve) => {
		control.listen(0, "127.0.0.1", () => resolve((control.address() as AddressInfo).port));
	});
	try {
		const { code, error, elapsed, lag } = await script.run({
			...createInput({ host: "127.0.0.1", port: proxy.port }),
			freezeUrl: `http://127.0.0.1:${controlPort}`,
		});

		expect(code, error).toBe("ERR_STEP_TIMEOUT");
		expect(error).not.toContain("did not stop");
		// A stop that hangs would take 5 s alone
		expect(elapsed).toBeLessThan(5000);
		expect(lag).toBeLessThan(1000);
	} finally {
		control.close();
		await proxy.close();
	}
}
