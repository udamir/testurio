/**
 * The three shapes of a gRPC stream, the types of its messages, and the end of a server.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { DisconnectReason } from "testurio";
import { build } from "tsup";
import { describe, expect, it } from "vitest";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import {
	ANY_PORT,
	addressOf,
	SHAPES_PROTO,
	SHAPES_SERVICE,
	serviceOf,
	streamClient,
	streamServer,
} from "../helpers/grpc-peers";
import { act, runCase, warningsOf } from "../helpers/run-case";

const always = { matcher: () => true };

/** Client and server, optionally with a proxy between them */
function createPeers(methodName: string, isProxied = false) {
	const options = { protocol: { methodName } };
	const server = streamServer("server", options);
	const proxy = streamServer("proxy", { ...options, targetAddress: () => server.address ?? ANY_PORT });
	const client = streamClient("client", isProxied ? proxy : server, options);
	return { server, client, components: isProxied ? [server, proxy, client] : [server, client] };
}

describe("shapes of gRPC streams", () => {
	it.each([false, true])("T-GRP-16 gets all events of a server stream and its end (proxy: %s)", async (isProxied) => {
		const { server, client, components } = createPeers("Count", isProxied);
		const [received, asked]: unknown[][] = [[], []];
		let reason: DisconnectReason | undefined;

		const { error } = await runCase(components, (test) => {
			const stream = test.use(client);
			const mock = test.use(server);
			mock.onConnection("link");
			mock.onMessage("Count").assert((message) => asked.push(message) > 0);
			stream.onEvent("Count").assert((event) => received.push(event) > 0);
			stream.connect();
			stream.sendMessage("Count", { value: 3 });
			for (const value of [1, 2, 3]) mock.sendEvent("link", "Count", { value });
			mock.disconnect("link");
			stream.waitDisconnect(always).assert((ending) => {
				reason = ending;
				return true;
			});
		});

		expect(error).toBeUndefined();
		expect(asked).toEqual([{ value: 3 }]);
		expect(received).toEqual([{ value: 1 }, { value: 2 }, { value: 3 }]);
		expect(reason).toMatchObject({ code: grpc.status.OK });
		expect(reason?.error).toBeUndefined();
	});

	it.each([false, true])("T-GRP-17 gets the answer of a client stream after its end (proxy: %s)", async (isProxied) => {
		const { server, client, components } = createPeers("Sum", isProxied);
		const [received, answers]: unknown[][] = [[], []];
		let reason: DisconnectReason | undefined;

		const { error } = await runCase(components, (test) => {
			const stream = test.use(client);
			const mock = test.use(server);
			mock.onConnection("link");
			mock.onMessage("Sum").assert((message) => received.push(message) > 0);
			stream.connect();
			for (const value of [1, 2, 3]) stream.sendMessage("Sum", { value });
			stream.disconnect();
			mock.waitMessage("Sum", { matcher: (message) => Object(message).value === 3 });
			mock.sendEvent("link", "Sum", { count: 3, sum: 6 });
			stream.waitEvent("Sum", always).assert((event) => answers.push(event) > 0);
			stream.waitDisconnect(always).assert((ending) => {
				reason = ending;
				return true;
			});
		});

		expect(error).toBeUndefined();
		expect(received).toEqual([{ value: 1 }, { value: 2 }, { value: 3 }]);
		expect(answers).toEqual([{ count: 3, sum: 6 }]);
		expect(reason).toMatchObject({ code: grpc.status.OK });
	});

	it("T-GRP-18 refuses a second message on a server stream", async () => {
		const { client, components } = createPeers("Count");
		const { failure, error } = await runCase(components, (test) => {
			const stream = test.use(client);
			stream.connect();
			stream.sendMessage("Count", { value: 1 });
			stream.sendMessage("Count", { value: 2 });
		});
		expect(failure?.code).toBe("ERR_NOT_CONNECTED");
		expect(error).toContain("a server stream takes only one message");
	});

	it("T-GRP-18 refuses a second answer on a client stream", async () => {
		const { server, client, components } = createPeers("Sum");
		const { failure, error } = await runCase(components, (test) => {
			const stream = test.use(client);
			const mock = test.use(server);
			mock.onConnection("link");
			stream.connect();
			stream.sendMessage("Sum", { value: 1 });
			mock.sendEvent("link", "Sum", { count: 1 });
			mock.sendEvent("link", "Sum", { count: 2 });
		});
		expect(failure?.code).toBe("ERR_NOT_CONNECTED");
		expect(error).toContain("a client stream gets only one answer");
	});

	it.each(["Count", "Sum", "EchoAll"])("T-GRP-18 gives the status that ends %s to waitDisconnect", async (method) => {
		const { server, client, components } = createPeers(method);
		let reason: DisconnectReason | undefined;
		const { error } = await runCase(components, (test) => {
			const stream = test.use(client);
			const mock = test.use(server);
			mock.onConnection("link");
			stream.connect();
			stream.sendMessage(method, {});
			mock.disconnect("link", { code: grpc.status.FAILED_PRECONDITION, message: "not now" });
			stream.waitDisconnect(always).assert((ending) => {
				reason = ending;
				return true;
			});
		});
		expect(error).toBeUndefined();
		expect(reason).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, message: "not now" });
	});
});

describe("types of messages", () => {
	it.each([
		["one nested object without a oneof", "EchoNested", { id: "1", inner: { text: "a" } }, "EchoNested"],
		["a oneof", "EchoChoice", { id: "1", b: { text: "a" } }, "b"],
		["a oneof that is empty", "EchoChoice", { id: "1" }, "EchoChoice"],
		["two oneofs, both set", "EchoChoice", { a: { text: "a" }, d: "x" }, "a"],
		["two oneofs, the second one set", "EchoChoice", { d: "x" }, "d"],
	])("T-GRP-19 has the type for %s", async (_, method, message, type) => {
		const { server, client, components } = createPeers(method);
		const result = await runCase(components, (test) => {
			const stream = test.use(client);
			test
				.use(server)
				.onMessage(type)
				.mockEvent(type, () => message);
			stream.connect();
			stream.sendMessage(type, message);
			stream.waitEvent(type, always).timeout(2000);
		});
		expect(result.error).toBeUndefined();
		expect(warningsOf(result)).toEqual([]);
	});
});

describe("end of a stream server", () => {
	it("T-GRP-23 does not wait for a foreign client that stays", async () => {
		const server = streamServer("server", { protocol: { methodName: "EchoAll" } });
		const { path, requestSerialize, responseDeserialize } = (await serviceOf(SHAPES_PROTO, SHAPES_SERVICE)).EchoAll;
		let client: grpc.Client | undefined;
		let stopsAt = 0;

		const result = await runCase([server], (test) => {
			test.use(server).onConnection("link");
			act(test, () => {
				const { host, port } = addressOf(server)();
				client = new grpc.Client(`${host}:${port}`, grpc.credentials.createInsecure());
				const call = client.makeBidiStreamRequest(path, requestSerialize, responseDeserialize);
				call.on("error", () => {});
				call.write({ type: "a" });
			});
			test.use(server).waitMessage("EchoAll", always);
			act(test, () => {
				stopsAt = performance.now();
			});
		});
		const duration = performance.now() - stopsAt;
		client?.close();

		expect(result.error).toBeUndefined();
		expect(server.getState()).toBe("stopped");
		expect(duration).toBeLessThan(1000);
	});

	it("T-GRP-23 keeps no channel open that would keep the process alive", async () => {
		const root = path.resolve(import.meta.dirname, "../..");
		// Below the package, so that the script finds @grpc/grpc-js
		const outDir = await mkdtemp(path.join(root, "packages/protocol-grpc/node_modules/.temp-exit-"));
		try {
			await build({
				entry: [path.join(root, "tests/fixtures/scripts/grpc-exit.ts")],
				config: false,
				outDir,
				format: "esm",
				silent: true,
				external: [/^@grpc\//],
				noExternal: [/^@?testurio/],
				esbuildOptions: (options) => {
					options.alias = {
						"testurio/internal": path.join(root, "packages/core/src/internal.ts"),
						testurio: path.join(root, "packages/core/src"),
						"@testurio/protocol-grpc": path.join(root, "packages/protocol-grpc/src"),
					};
				},
			});
			const script = path.join(outDir, "grpc-exit.mjs");
			const { stdout } = await promisify(execFile)(process.execPath, [script], { timeout: 10_000, cwd: root });
			const { passed, error, lag } = JSON.parse(stdout);
			expect(passed, error).toBe(true);
			expect(lag).toBeLessThan(500);
		} finally {
			await rm(outDir, { recursive: true, force: true });
		}
	});
});
