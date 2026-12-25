/**
 * Checks of options.
 */

import { readFileSync } from "node:fs";
import {
	AsyncClient,
	AsyncServer,
	Client,
	DataSource,
	HttpProtocol,
	Publisher,
	Server,
	Subscriber,
	TesturioError,
} from "testurio";
import {
	checkAddress,
	checkDuration,
	checkFunction,
	checkOptions,
	checkPort,
	checkSchemaMap,
	checkTls,
	required,
	type SchemaKind,
} from "testurio/internal";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "../../packages/protocol-grpc/src";
import { TcpProtocol } from "../../packages/protocol-tcp/src";
import { WebSocketProtocol } from "../../packages/protocol-ws/src";
import { runCase } from "../helpers/run-case";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

const owner = 'Client "api"';

function failure(run: () => unknown): TesturioError {
	try {
		run();
	} catch (error) {
		if (error instanceof TesturioError) return error;
		throw error;
	}
	throw new Error("Expected a TesturioError");
}

describe("checkOptions", () => {
	const rules = { timeout: checkDuration, listenAddress: required(checkAddress), onError: checkFunction };

	it("accepts the known options", () => {
		const options = { timeout: 5, listenAddress: { host: "::1", port: 0 }, onError: undefined };
		expect(() => checkOptions(owner, options, rules)).not.toThrow();
	});

	it.each<[string, unknown, string, string]>([
		["no object", undefined, "options", "an object"],
		["an unknown option", { listenAddress: { host: "h", port: 1 }, timeot: 1 }, "timeot", "one of timeout, "],
		["a missing option", {}, "listenAddress", "an address"],
		["a text as function", { listenAddress: { host: "h", port: 1 }, onError: "x" }, "onError", "a function"],
	])("refuses %s", (_, options, path, expected) => {
		const error = failure(() => checkOptions(owner, options, rules));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_OPTION", details: { owner, path } });
		expect(error.details.expected).toContain(expected);
	});

	it.each([Number.NaN, -1, 2 ** 31, Number.POSITIVE_INFINITY, "5", null])("refuses %s as duration", (value) => {
		expect(failure(() => checkDuration(owner, "timeout", value)).code).toBe("ERR_INVALID_OPTION");
	});

	it.each([-1, 65536, 1.5, "80", Number.NaN])("refuses %s as port", (value) => {
		expect(failure(() => checkPort(owner, "port", value)).code).toBe("ERR_INVALID_OPTION");
	});

	it.each([
		["http://localhost", "host"],
		["localhost:80", "host"],
		["", "host"],
		[5, "host"],
	])("refuses %s as host", (host, field) => {
		const error = failure(() => checkAddress(owner, "targetAddress", { host, port: 80 }));
		expect(error.details.path).toBe(`targetAddress.${field}`);
	});
});

describe("checkSchemaMap", () => {
	it.each<[string, unknown, SchemaKind, string]>([
		["a path of a .proto file", "service.proto", "sync", "schema"],
		["a number", 5, "sync", "schema"],
		["a text as schema", { g: { request: "x" } }, "sync", "schema.g.request"],
		["one schema instead of a map", z.object({ id: z.number() }), "sync", "schema"],
		["one schema instead of topics", z.object({ id: z.number() }), "topics", "schema"],
		["a schema without direction", { g: z.string() }, "sync", "schema.g"],
		["a text as message schema", { clientMessages: { ping: "x" } }, "async", "schema.clientMessages.ping"],
		["a text as topic schema", { orders: "x" }, "topics", "schema.orders"],
	])("T-USE-32: refuses %s", (_, schema, kind, path) => {
		const error = failure(() => checkSchemaMap(owner, "schema", schema, kind));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_SCHEMA", details: { owner, path } });
		expect(error.message).toContain("protoPath");
	});

	it.each<[unknown, SchemaKind]>([
		[{}, "sync"],
		[undefined, "sync"],
		[{ g: { request: z.string() }, h: {} }, "sync"],
		[{ clientMessages: { ping: z.string() } }, "async"],
		[{ orders: { parse: (data: unknown) => data } }, "topics"],
	])("T-USE-32: accepts %j", (schema, kind) => {
		expect(() => checkSchemaMap(owner, "schema", schema, kind)).not.toThrow();
	});
});

describe("checkTls", () => {
	const pem = (name: string) => readFileSync(new URL(`../fixtures/tls/${name}.pem`, import.meta.url), "utf8");
	const [cert, key, expired, otherKey] = ["cert", "key", "expired-cert", "other-key"].map(pem);
	const place = { component: "api", componentType: "Server" };

	it.each<[string, object, string, string]>([
		["a word", { cert: "nonsense", key }, "cert", "is no PEM text"],
		["a path", { cert: "./server.crt", key }, "cert", "looks like a path"],
		["an empty text", { cert: "", key }, "cert", "is empty"],
		["a Buffer", { cert: Buffer.from(cert), key }, "cert", "must be PEM text"],
		["a broken certificate", { cert: cert.replace("MII", "XXX"), key }, "cert", "cannot be read"],
		["the key of another certificate", { cert, key: otherKey }, "key", "does not belong to tls.cert"],
		["a certificate without key", { cert }, "key", "is missing"],
		["no certificate on a server", { enabled: true }, "cert", "is missing"],
		["an expired authority", { cert, key, ca: expired }, "ca", "expired on 2020-01-02"],
		["a word as authority", { cert, key, ca: "nonsense" }, "ca", "is no PEM text"],
	])("T-USE-33: refuses %s", (_, tls, field, reason) => {
		const error = failure(() => checkTls(tls, { ...place, server: true }));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_TLS", details: { ...place, field } });
		expect(error.message).toContain(`Server "api": option "tls.${field}" ${reason}`);
		for (const secret of ["nonsense", "server.crt,", cert.slice(100, 140), key.slice(100, 140)]) {
			expect(error.message + JSON.stringify(error.details)).not.toContain(secret);
		}
	});

	it("T-USE-33: an authority alone switches TLS on", () => {
		expect(checkTls({ ca: cert })).toEqual({ enabled: true, ca: cert });
	});

	it("T-USE-33: accepts a bundle with one valid authority", () => {
		expect(() => checkTls({ ca: `${expired}\n${cert}` })).not.toThrow();
	});

	it("T-USE-33: enabled: false ignores the rest", () => {
		expect(checkTls({ enabled: false, cert: "nonsense" }, { server: true })).toBeUndefined();
		expect(checkTls(undefined, { server: true })).toBeUndefined();
	});

	it("T-USE-33: refuses unknown options", () => {
		expect(failure(() => checkTls({ rejectUnauthorized: false }))).toMatchObject({
			code: "ERR_INVALID_TLS",
			details: { field: "rejectUnauthorized" },
		});
	});
});

describe("Options of a component", () => {
	const address = { host: "127.0.0.1", port: 1 };
	const http = new HttpProtocol();
	const ws = new WebSocketProtocol();
	const components = [
		{ type: Client, first: "protocol", valid: { protocol: http, targetAddress: address } },
		{ type: Server, first: "protocol", valid: { protocol: http, listenAddress: address } },
		{ type: AsyncClient, first: "protocol", valid: { protocol: ws, targetAddress: address } },
		{ type: AsyncServer, first: "protocol", valid: { protocol: ws, listenAddress: address } },
		{ type: Publisher, first: "adapter", valid: { adapter: createFakeMQAdapter() } },
		{ type: Subscriber, first: "adapter", valid: { adapter: createFakeMQAdapter() } },
		{ type: DataSource, first: "adapter", valid: { adapter: createFakeAdapter() } },
	].map((component) => ({ ...component, kind: component.type.name }));

	type Constructor = (typeof components)[number]["type"];

	/** The error of `new type(name, options)` with values that the types refuse */
	function refusal(type: Constructor, name: unknown, options?: unknown) {
		const error = failure(() => Reflect.construct(type, [name, options]));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_OPTION" });
		return error;
	}

	describe.each(components)("$kind", ({ type, kind, first, valid }) => {
		it.each([[undefined], [{}], [null]])("T-USE-25: refuses %s as options", (options) => {
			const error = refusal(type, "x", options);
			expect(error.details).toMatchObject({ owner: `${kind} "x"`, path: first });
		});

		it.each(["", " ", undefined, 5])("T-USE-25: refuses the name %j", (name) => {
			expect(refusal(type, name, valid).details).toMatchObject({ owner: kind, path: "name" });
		});

		it("T-USE-25: refuses an unknown option and accepts the valid ones", () => {
			expect(refusal(type, "x", { ...valid, adress: 1 }).details.path).toBe("adress");
			expect(() => Reflect.construct(type, ["x", valid])).not.toThrow();
		});
	});

	describe.each([
		{ type: Client, option: "targetAddress", valid: { protocol: http } },
		{ type: AsyncClient, option: "targetAddress", valid: { protocol: ws } },
		{ type: Server, option: "listenAddress", valid: { protocol: http } },
		{ type: AsyncServer, option: "listenAddress", valid: { protocol: ws } },
		{ type: Server, option: "targetAddress", valid: { protocol: http, listenAddress: address } },
		{ type: AsyncServer, option: "targetAddress", valid: { protocol: ws, listenAddress: address } },
	])("$option of $type.name", ({ type, option, valid }) => {
		it.each([undefined, "8080", "abc", -1, 65536, 1.5, Number.NaN])("T-USE-26: refuses the port %j", (port) => {
			const error = refusal(type, "x", { ...valid, [option]: { host: "h", port } });
			expect(error.details.path).toBe(`${option}.port`);
		});

		it.each(["", "http://x", "x:80"])("T-USE-26: refuses the host %j", (host) => {
			const error = refusal(type, "x", { ...valid, [option]: { host, port: 80 } });
			expect(error.details.path).toBe(`${option}.host`);
			if (host) expect(error.message).toMatch(/Fix: .*host.*port/);
		});
	});

	it.each([
		{ type: Client, option: "targetAddress", protocol: http },
		{ type: Server, option: "listenAddress", protocol: http },
		{ type: AsyncClient, option: "targetAddress", protocol: ws },
		{ type: AsyncServer, option: "listenAddress", protocol: ws },
	])("T-USE-26: $type.name needs $option", ({ type, option, protocol }) => {
		expect(refusal(type, "x", { protocol }).details.path).toBe(option);
	});

	it.each<[string, Constructor, object, string, string]>([
		["Server with WebSocketProtocol", Server, { protocol: ws }, "protocol", "use AsyncServer"],
		["Client with WebSocketProtocol", Client, { protocol: ws }, "protocol", "use AsyncClient"],
		["AsyncServer with HttpProtocol", AsyncServer, { protocol: http }, "protocol", "use Server"],
		["AsyncClient with HttpProtocol", AsyncClient, { protocol: http }, "protocol", "use Client"],
		["a class instead of an object", Server, { protocol: HttpProtocol }, "protocol", "new HttpProtocol(...)"],
		[
			"DataSource with a queue",
			DataSource,
			{ adapter: createFakeMQAdapter() },
			"adapter",
			"use Publisher or Subscriber",
		],
		["Publisher with a data source", Publisher, { adapter: createFakeAdapter() }, "adapter", "use DataSource"],
		["Subscriber with a data source", Subscriber, { adapter: createFakeAdapter() }, "adapter", "use DataSource"],
	])("T-USE-27: refuses %s", (_, type, options, path, hint) => {
		const error = refusal(type, "x", options);
		expect(error.details.path).toBe(path);
		expect(error.message).toContain(hint);
	});

	describe("a path in an address", () => {
		const withPath = { ...address, path: "/api" };
		const sync = [
			{ protocol: http, hint: "put the path into the requests and routes" },
			{ protocol: new GrpcUnaryProtocol(), hint: "remove it" },
		];
		const async = [
			{ protocol: new TcpProtocol(), hint: "remove it" },
			{ protocol: new GrpcStreamProtocol(), hint: "remove it" },
		];
		const cases = (
			protocols: Array<{ protocol: { type: string }; hint: string }>,
			client: Constructor,
			server: Constructor
		) =>
			protocols.flatMap(({ protocol, hint }) => [
				{ type: client, option: "targetAddress", valid: { protocol }, name: protocol.type, hint },
				{ type: server, option: "listenAddress", valid: { protocol }, name: protocol.type, hint },
				{
					type: server,
					option: "targetAddress",
					valid: { protocol, listenAddress: address },
					name: protocol.type,
					hint,
				},
			]);

		it.each([
			...cases(sync, Client, Server),
			...cases(async, AsyncClient, AsyncServer),
		])("is refused in $option of $type.name with $name", ({ type, option, valid, hint }) => {
			const error = refusal(type, "x", { ...valid, [option]: withPath });
			expect(error.details).toMatchObject({ path: `${option}.path`, received: '"/api"' });
			expect(error.message).toContain(`Fix: ${hint}`);
		});

		it("is accepted by WebSocket and by a protocol that says nothing about it", () => {
			const own = { kind: "sync", type: "own", createClient: () => {}, createServer: () => {} };
			expect(() => new AsyncClient("x", { protocol: ws, targetAddress: withPath })).not.toThrow();
			expect(() => new AsyncServer("x", { protocol: ws, listenAddress: withPath })).not.toThrow();
			expect(() => Reflect.construct(Client, ["x", { protocol: own, targetAddress: withPath }])).not.toThrow();
		});

		it("is refused when a function returns it", async () => {
			const listenAddress = { host: "127.0.0.1", port: 0 };
			const targetAddress = () => withPath;
			const tcp = new TcpProtocol();
			const client = await runCase([new Client("x", { protocol: http, targetAddress })], () => {});
			const proxy = await runCase([new Server("x", { protocol: http, listenAddress, targetAddress })], () => {});
			const server = new AsyncServer("tcp proxy", { protocol: tcp, listenAddress, targetAddress });
			const tcpClient = new AsyncClient("tcp", { protocol: tcp, targetAddress: () => server.address ?? address });
			const tcpProxy = await runCase([server, tcpClient], (test) => {
				test.use(tcpClient).connect();
				test.use(tcpClient).sendMessage("a", {});
				test.use(tcpClient).waitDisconnect();
			});
			const direct = new AsyncClient("direct", { protocol: tcp, targetAddress });
			const own = await runCase([direct], (test) => test.use(direct).connect());
			for (const { failure, error } of [client, proxy, tcpProxy, own]) {
				expect(failure?.code, error).toBe("ERR_INVALID_OPTION");
				expect(error).toContain('"targetAddress().path"');
			}
		});
	});
});
