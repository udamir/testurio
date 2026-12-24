/**
 * The DataSource component with its adapters, without a database.
 */

import { ClickHouseAdapter } from "@testurio/adapter-clickhouse";
import { MongoAdapter } from "@testurio/adapter-mongo";
import { PostgresAdapter } from "@testurio/adapter-pg";
import { DataSource, type Step, scenario, type TestResult, TesturioError, testCase } from "testurio";
import { connectionError, hideSecrets, secretsOf } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { createFakeAdapter, createInMemoryClient } from "../mocks/fakeDSAdapter";

function run(db: DataSource<ReturnType<typeof createFakeAdapter>>, timeout: number | undefined, build: Build) {
	return scenario({ name: "s", components: [db], timeout }).run(testCase("t", (test) => build(test.use(db))));
}
type Build = (steps: ReturnType<DataSource<ReturnType<typeof createFakeAdapter>>["createStepBuilder"]>) => void;

function thrown(call: () => unknown): TesturioError {
	try {
		call();
	} catch (error) {
		if (error instanceof TesturioError) return error;
		throw error;
	}
	throw new Error("Expected a TesturioError");
}

describe("the signal of exec()", () => {
	it.each([
		["the timeout of the step", 50, undefined, "ERR_STEP_TIMEOUT"],
		["the timeout of the test case", undefined, 50, "ERR_TEST_TIMEOUT"],
	])("T-DS-02: is aborted at %s", async (_, stepTimeout, testTimeout, code) => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const signals: AbortSignal[] = [];
		for (const isPolled of [false, true]) {
			const result = await run(db, testTimeout, (steps) => {
				const step = steps.exec("hang", (_client, { signal }) => {
					signals.push(signal);
					return new Promise<never>(() => {});
				});
				if (stepTimeout) step.timeout(stepTimeout);
				if (isPolled) step.retry(() => true);
			});

			expect(result.testCases[0].failure?.code).toBe(code);
		}
		expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]);
		for (const { reason } of signals) expect(reason).toMatchObject({ code });
	});

	it("T-DS-02: is open while the step runs and aborted when it has passed", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const seen: boolean[] = [];
		let signal: AbortSignal | undefined;

		const result = await run(db, undefined, (steps) => {
			steps
				.exec("read", async (_client, context) => {
					signal = context.signal;
					seen.push(signal.aborted);
				})
				.assert(() => {
					seen.push(signal?.aborted ?? true);
				});
			steps.exec("next", async () => {
				seen.push(signal?.aborted ?? false);
			});
		});

		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual([false, false, true]);
	});

	it("T-DS-02: outside of a test case it is aborted when the component stops", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		await db.start();
		const signal = await db.exec(async (_client, context) => context.signal);

		expect(signal.aborted).toBe(false);
		await db.stop();
		expect(signal.aborted).toBe(true);
	});
});

describe("MongoAdapter", () => {
	const clientOptions = (config: ConstructorParameters<typeof MongoAdapter>[0]) => {
		const adapter = new MongoAdapter(config);
		// The driver connects with its first command, not when it is created
		return Reflect.get(Object(Reflect.apply(Reflect.get(adapter, "createClient"), adapter, [])), "options");
	};
	const selectionTimeout = async (config: ConstructorParameters<typeof MongoAdapter>[0]) =>
		clientOptions(config).serverSelectionTimeoutMS;

	it("T-DS-06: looks 5000 ms for a server unless the user gives another time", async () => {
		const uri = "mongodb://localhost:27017";

		expect(await selectionTimeout({ uri })).toBe(5000);
		expect(await selectionTimeout({ uri, serverSelectionTimeoutMS: 700 })).toBe(700);
		expect(await selectionTimeout({ uri: `${uri}/?serverSelectionTimeoutMS=800` })).toBe(800);
		expect(await selectionTimeout({ uri, options: { serverSelectionTimeoutMS: 900 } })).toBe(900);
	});

	it.each([
		["host", { host: "h", database: "shop" }, "shop"],
		["a URI", { uri: "mongodb://h/shop" }, "shop"],
		["a URI without a database", { uri: "mongodb://h" }, "admin"],
		["a URI with another login", { uri: "mongodb://a:b@h/shop" }, "shop"],
		["a URI and authSource", { uri: "mongodb://h/shop", authSource: "users" }, "users"],
	])("uses username and password next to %s", (_, config, source) => {
		const options = clientOptions({ ...config, username: "u@x", password: "p:/w", replicaSet: "rs" });

		expect(options.credentials).toMatchObject({ username: "u@x", password: "p:/w", source });
		expect(options.replicaSet).toBe("rs");
	});

	it("keeps the login of the URI when only authSource is given", () => {
		const { credentials } = clientOptions({ uri: "mongodb://a:b@h/shop", authSource: "users" });

		expect(credentials).toMatchObject({ username: "a", password: "b", source: "users" });
	});

	it("refuses a password without a username", () => {
		const error = thrown(() => new MongoAdapter({ uri: "mongodb://a@h", password: "s3cret" }));

		expect(error).toMatchObject({ code: "ERR_INVALID_OPTION", details: { owner: "MongoAdapter", path: "username" } });
		expect(error.message).not.toContain("s3cret");
	});
});

describe("init() and dispose()", () => {
	const unreachable = async () => {
		const port = await getFreePort();
		const host = "127.0.0.1";
		return {
			PostgresAdapter: new PostgresAdapter({ host, port }),
			MongoAdapter: new MongoAdapter({ host, port, serverSelectionTimeoutMS: 100 }),
			ClickHouseAdapter: new ClickHouseAdapter({ host, port }),
		};
	};

	it.each([
		"PostgresAdapter",
		"MongoAdapter",
		"ClickHouseAdapter",
	] as const)("T-DS-07: %s can start again after a failure, and dispose() is always safe", async (name) => {
		const adapter = (await unreachable())[name];

		await expect(adapter.dispose()).resolves.toBeUndefined();
		for (let attempt = 0; attempt < 2; attempt++) {
			await expect(adapter.init()).rejects.toMatchObject({ code: "ERR_COMPONENT_START" });
		}
		await expect(adapter.dispose()).resolves.toBeUndefined();
		await expect(Promise.all([adapter.dispose(), adapter.dispose()])).resolves.toBeDefined();
		expect(adapter.isConnected()).toBe(false);
		expect(thrown(() => adapter.getClient())).toMatchObject({ code: "ERR_NOT_STARTED" });
	});

	it.each([
		"PostgresAdapter",
		"MongoAdapter",
		"ClickHouseAdapter",
	] as const)("T-DS-07: %s that is disposed while it starts does not connect", async (name) => {
		const adapter = (await unreachable())[name];
		const start = expect(adapter.init()).rejects.toMatchObject({ code: "ERR_COMPONENT_START" });

		await adapter.dispose();
		await start;
		expect(adapter.isConnected()).toBe(false);
	});
});

describe("errors of the callback", () => {
	const driverError = Object.assign(new Error('relation "orders" does not exist'), { code: "42P01" });

	it.each<[string, unknown, string]>([
		["an Error", new Error("boom"), "boom"],
		["a text", "no luck", "no luck"],
		["undefined", undefined, "undefined was thrown"],
		["an error of a driver", driverError, 'relation "orders" does not exist'],
	])("T-DS-08: %s is reported with exec and its description", async (_, reason, text) => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });

		const result = await run(db, undefined, (steps) => {
			steps.exec("find order", async () => {
				throw reason;
			});
		});

		const { failure } = result.testCases[0];
		expect(failure).toMatchObject({ code: "ERR_HANDLER_THREW", status: "broken" });
		expect(errorOf(result).split("\n")[0]).toBe(text);
		expect(errorOf(result)).toContain('Thrown by: exec("find order") of DataSource "db"');
		expect(Reflect.get(Object(failure?.error), "cause")).toBe(reason);
	});

	it("T-DS-08: a driver that repeats the password does not give it away", async () => {
		const adapter = Object.assign(createFakeAdapter(), { config: { password: "s3cret-db" } });
		const db = new DataSource("db", { adapter });
		const cause = Object.assign(new Error("inner s3cret-db"), { input: "x:s3cret-db@h" });
		const reason = Object.assign(new Error("login with s3cret-db failed", { cause }), { code: "28P01" });

		const result = await run(db, undefined, (steps) => {
			steps.exec("read", async () => {
				throw reason;
			});
		});

		expect(errorOf(result)).toContain("login with *** failed");
		expect(result.testCases[0].failure?.error).toHaveProperty("cause.code", "28P01");
		expect([reason.message, reason.stack, cause.message, cause.input].join()).not.toContain("s3cret");
	});
});

describe("results", () => {
	it.each([[0], [null], [""], [undefined], [false]])("T-DS-09: exec() may return %j", async (value) => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });

		const result = await run(db, undefined, (steps) => {
			steps.exec("read", async () => value);
		});

		expect(result.passed, errorOf(result)).toBe(true);
	});

	it("T-DS-09: null of a transform reaches the next assertion", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const seen: unknown[] = [];
		await db.start();
		const step: Step = {
			id: "step",
			type: "exec",
			component: db,
			mode: "action",
			params: { callback: async () => 1 },
			handlers: [
				{ type: "transform", params: { handler: () => null } },
				{ type: "assert", params: { predicate: (value: unknown) => seen.push(value) } },
			],
		};

		await db.executeStep(step);

		expect(seen).toEqual([null]);
	});
});

describe("one adapter in two components", () => {
	const create = () => {
		const log: string[] = [];
		const adapter = createFakeAdapter(createInMemoryClient(), {
			onInit: () => log.push("init"),
			onDispose: () => log.push("dispose"),
		});
		return { log, adapter, first: new DataSource("a", { adapter }), second: new DataSource("b", { adapter }) };
	};

	it("T-DS-10: is opened and closed once, and both work", async () => {
		const { log, first, second } = create();

		const results: TestResult[] = [];
		for (let count = 0; count < 2; count++) {
			results.push(
				await scenario({ name: "s", components: [first, second] }).run(
					testCase("t", (test) => {
						test.use(first).exec("write", async (client) => client.set("key", 7));
						test
							.use(second)
							.exec("read", async (client) => client.get("key"))
							.assert((value) => value === 7);
					})
				)
			);
		}

		for (const result of results) expect(result.passed, errorOf(result)).toBe(true);
		expect(log).toEqual(["init", "dispose", "init", "dispose"]);
	});

	it("T-DS-10: stays open until the last component has stopped", async () => {
		const { log, adapter, first, second } = create();
		await Promise.all([first.start(), second.start()]);

		await first.stop();
		expect(await second.exec(async (client) => client.get("key"))).toBeNull();
		await second.stop();

		expect(log).toEqual(["init", "dispose"]);
		expect(adapter.isConnected()).toBe(false);
	});

	it("T-DS-10: a failed start of one leaves the other alone", async () => {
		const { log, adapter, first, second } = create();
		const { init } = adapter;
		adapter.init = () => Promise.reject(new Error("not yet"));
		await expect(first.start()).rejects.toThrow("not yet");
		adapter.init = init;
		await second.start();

		await first.stop();

		expect(adapter.isConnected()).toBe(true);
		await second.stop();
		expect(log).toEqual(["init", "dispose"]);
	});
});

describe("connection data", () => {
	const create: Record<string, (config: unknown) => unknown> = {
		PostgresAdapter: (config) => Reflect.construct(PostgresAdapter, [config]),
		MongoAdapter: (config) => Reflect.construct(MongoAdapter, [config]),
		ClickHouseAdapter: (config) => Reflect.construct(ClickHouseAdapter, [config]),
	};
	const url = { PostgresAdapter: "connectionString", MongoAdapter: "uri", ClickHouseAdapter: "url" };
	const valid = {
		PostgresAdapter: "postgres://localhost/db",
		MongoAdapter: "mongodb://localhost",
		ClickHouseAdapter: "http://localhost:8123",
	};

	describe.each(["PostgresAdapter", "MongoAdapter", "ClickHouseAdapter"] as const)("of %s", (owner) => {
		const name = url[owner];
		it.each<[string, unknown, string]>([
			["no options", undefined, name],
			["missing data", {}, name],
			["options of the driver only", { options: {} }, name],
			["URL and host", { [name]: valid[owner], host: "localhost" }, "host"],
			["URL and port", { [name]: valid[owner], port: 5 }, "port"],
			["a URL without protocol", { [name]: "localhost" }, name],
			["a URL of another type", { [name]: 5 }, name],
			["a port that is a text", { host: "localhost", port: "5432" }, "port"],
			["a host with a protocol", { host: "tcp://localhost" }, "host"],
			["an unknown key", { host: "localhost", databse: "d" }, "databse"],
			["driver options that are no object", { host: "localhost", options: "x" }, "options"],
		])("T-USE-42: %s", (_, config, path) => {
			const error = thrown(() => create[owner](config));

			expect(error).toMatchObject({ code: "ERR_INVALID_OPTION", details: { owner, path } });
			expect(error.message).toContain(`Invalid option "${path}" for ${owner}: expected `);
		});

		it("T-USE-42: a wrong URL is not shown, because it may hold a password", () => {
			expect(thrown(() => create[owner]({ [name]: "u:s3cret-pw@localhost" })).message).not.toContain("s3cret");
		});

		it("T-USE-42: URL or host is enough", () => {
			for (const config of [{ [name]: valid[owner] }, { host: "localhost" }, { database: "d" }]) {
				expect(() => create[owner](config)).not.toThrow();
			}
		});
	});
});

describe("arguments of exec()", () => {
	it.each<[string, unknown[]]>([
		["nothing", []],
		["only a description", ["x"]],
		["a number", [5]],
		["a number as callback", ["x", 5]],
	])("T-USE-60: %s", (_, args) => {
		const steps = new DataSource("db", { adapter: createFakeAdapter() }).createStepBuilder({
			phase: "test",
			registerStep: () => {},
		});

		const error = thrown(() => Reflect.apply(steps.exec, steps, args));

		expect(error).toMatchObject({ code: "ERR_INVALID_ARGUMENT", details: { method: "exec", argument: "callback" } });
		expect(error.message).toContain('DataSource "db"');
	});
});

describe("secrets of an adapter", () => {
	it("T-DS-08: are found in fields and URLs, encoded and decoded", () => {
		const config = {
			host: "h",
			password: "s3cret-1",
			uri: "mongodb+srv://user:s3cret%402@h/db?tlsCertificateKeyFilePassword=s3cret-3",
			options: { auth: { username: "user", password: "s3cret-4" }, log: () => {} },
		};

		const secrets = secretsOf(config);

		expect(secrets).toEqual(expect.arrayContaining(["s3cret-1", "s3cret%402", "s3cret@2", "s3cret-3", "s3cret-4"]));
		expect(secrets).toHaveLength(5);
		expect(secretsOf({ url: "http://localhost:8123" })).toEqual([]);
	});

	it("T-DS-08: frozen errors and cycles do no harm", () => {
		const cycle = new Error("s3cret");
		cycle.cause = cycle;

		expect(hideSecrets(cycle, ["s3cret"])).toBe(cycle);
		expect(cycle.message).toBe("***");
		expect(
			connectionError({ address: "h:1", cause: Object.freeze(new Error("s3cret")), config: { password: "s3cret" } })
				.message
		).not.toContain("s3cret");
	});
});
