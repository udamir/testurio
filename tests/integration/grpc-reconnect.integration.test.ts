/**
 * A gRPC unary client whose backend goes away and comes back: it connects again with the next request.
 */

import { readFileSync } from "node:fs";
import { connect, createServer, type Server as NetServer, type Socket } from "node:net";
import { type Address, scenario, stopKept, testCase } from "testurio";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import { newAddress } from "../helpers/async-pairs";
import {
	addressOf,
	callPlain,
	type PlainServer,
	startPlainServer,
	TEST_PROTO,
	TEST_SERVICE,
	unaryClient,
	unaryServer,
} from "../helpers/grpc-peers";

const HOST = "127.0.0.1";
const UNAVAILABLE = expect.objectContaining({
	code: "ERR_REQUEST_FAILED",
	details: expect.objectContaining({ code: grpc.status.UNAVAILABLE }),
});
/** One channel does not connect again within a test after a failed connection */
const LONG_PAUSE = { "grpc.initial_reconnect_backoff_ms": 600_000, "grpc.max_reconnect_backoff_ms": 600_000 };
const protocol = { channelOptions: LONG_PAUSE };
const kept = { lifetime: "run", protocol } as const;
const REQUEST = { payload: { user_id: 1 } };

afterEach(async () => {
	expect(await stopKept()).toEqual([]);
});

async function until(isTrue: () => boolean): Promise<void> {
	while (!isTrue()) await new Promise((done) => setTimeout(done, 1));
}

/** Answers with the user of the request and the metadata `token` of the call */
const getUser: grpc.handleUnaryCall<unknown, unknown> = ({ request, metadata }, callback) =>
	callback(null, { user_id: Object(request).user_id, name: String(metadata.get("token")) });

async function startBackend(handler = getUser, options?: Parameters<typeof startPlainServer>[3]): Promise<PlainServer> {
	const server = await startPlainServer(TEST_PROTO, TEST_SERVICE, { GetUser: handler }, options);
	onTestFinished(server.stop);
	return server;
}

/** The network between a client and its backend */
async function startNetwork(backend: Address) {
	const { port } = await newAddress();
	const clients = new Set<Socket>();
	let made = 0;
	const accept = (client: Socket) => {
		const target = connect(backend);
		clients.add(client);
		made++;
		client.once("close", () => {
			clients.delete(client);
			target.destroy();
		});
		target.once("close", () => client.destroy());
		for (const socket of [client, target]) socket.on("error", () => {});
		client.pipe(target).pipe(client);
	};
	let server: NetServer;
	const restore = async () => {
		server = createServer(accept);
		await new Promise<void>((resolve) => server.listen(port, HOST, resolve));
	};
	const cut = async () => {
		const closed = new Promise((resolve) => server.close(resolve));
		for (const client of clients) client.destroy();
		await closed;
	};
	await restore();
	onTestFinished(async () => {
		if (server.listening) await cut();
	});
	return {
		address: { host: HOST, port },
		/** Connections that are open now */
		open: () => clients.size,
		/** Connections that were made until now */
		made: () => made,
		cut,
		restore,
	};
}

function spyOnClose() {
	const closed = vi.spyOn(grpc.Client.prototype, "close");
	onTestFinished(() => closed.mockRestore());
	return closed;
}

type Api = ReturnType<typeof unaryClient>;

async function startClient(...args: Parameters<typeof unaryClient>): Promise<Api> {
	const client = unaryClient(...args);
	await client.start();
	onTestFinished(() => client.stop());
	return client;
}

describe("a gRPC unary client after an outage of its backend", () => {
	it("T-108: connects again with the next request, and has one connection", async () => {
		const closed = spyOnClose();
		const network = await startNetwork((await startBackend()).address);
		const client = await startClient("api", network, { protocol });
		await client.request("GetUser", REQUEST);

		for (const _ of [1, 2]) {
			await network.cut();
			await expect(client.request("GetUser", REQUEST)).rejects.toEqual(UNAVAILABLE);
			await expect(client.request("GetUser", REQUEST)).rejects.toEqual(UNAVAILABLE);
			await network.restore();
			const answers = await Promise.all([1, 2, 3].map(() => client.request("GetUser", REQUEST)));
			expect(answers).toHaveLength(3);
			expect(network.open()).toBe(1);
		}
		expect(network.made()).toBe(3);
		expect(closed).toHaveBeenCalledTimes(2);

		await client.stop();
		expect(closed).toHaveBeenCalledTimes(3);
		await until(() => network.open() === 0);
	});

	it("T-108: keeps TLS, the name of the certificate, metadata and the function address", async () => {
		const [cert, key] = ["cert", "key"].map((name) => readFileSync(`tests/fixtures/tls/${name}.pem`));
		const credentials = grpc.ServerCredentials.createSsl(null, [{ cert_chain: cert, private_key: key }]);
		const network = await startNetwork((await startBackend(getUser, { credentials })).address);
		const client = await startClient("api", network, {
			protocol,
			targetAddress: () => network.address,
			tls: { ca: String(cert), serverName: "localhost" },
		});
		const ask = () => client.request("GetUser", { ...REQUEST, metadata: { token: "secret" } });
		const answer = expect.objectContaining({ payload: expect.objectContaining({ user_id: 1, name: "secret" }) });
		expect(await ask()).toEqual(answer);

		await network.cut();
		await expect(ask()).rejects.toEqual(UNAVAILABLE);
		await network.restore();
		expect(await ask()).toEqual(answer);
	});

	it("T-108: lets a call go on that the old connection still has", async () => {
		let answerFirst: (() => void) | undefined;
		const closed = spyOnClose();
		const old = await startBackend((call, callback) => {
			if (answerFirst) getUser(call, callback);
			else answerFirst = () => getUser(call, callback);
		});
		const network = await startNetwork(old.address);
		const client = await startClient("api", network, { protocol });
		const first = client.request("GetUser", { payload: { user_id: 7 } });
		await until(() => answerFirst !== undefined);

		old.drain();
		const ask = () =>
			client.request("GetUser", REQUEST).then(
				() => true,
				() => false
			);
		while (await ask()) {}
		await startBackend(getUser, { port: old.address.port });
		expect(await ask()).toBe(true);
		expect(network.open()).toBe(2);
		expect(closed).not.toHaveBeenCalled();

		answerFirst?.();
		expect(await first).toEqual(expect.objectContaining({ payload: expect.objectContaining({ user_id: 7 }) }));
		expect(closed).toHaveBeenCalledTimes(1);
		await until(() => network.open() === 1);
	});

	it("T-108: stop() ends the calls and closes the connections of the old and the new channel", async () => {
		let calls = 0;
		const old = await startBackend(() => {
			calls++;
		});
		const network = await startNetwork(old.address);
		const client = await startClient("api", network, { protocol });
		const ask = () => client.request("GetUser", REQUEST).catch((error: unknown) => error);
		const first = ask();
		await until(() => calls === 1);
		old.drain();
		// The old backend does not answer, so only a refused call ends
		while (!(await Promise.race([ask().then(() => true), new Promise((done) => setTimeout(done, 5, false))]))) {}
		await startBackend(getUser, { port: old.address.port });
		await client.request("GetUser", REQUEST);
		expect(network.open()).toBe(2);

		await client.stop();
		expect(await first).toEqual(expect.objectContaining({ code: "ERR_REQUEST_FAILED" }));
		await until(() => network.open() === 0);
	});

	it.each([
		{ isLocal: 1, connections: 2 },
		{ isLocal: 0, connections: 1 },
	])("T-108: the channel options of the user win: local pool $isLocal", async ({ isLocal, connections }) => {
		const network = await startNetwork((await startBackend()).address);
		const channelOptions = { "grpc.use_local_subchannel_pool": isLocal };
		for (const name of ["first", "second"]) {
			const client = await startClient(name, network, { protocol: { channelOptions } });
			await client.request("GetUser", REQUEST);
		}
		expect(network.made()).toBe(connections);
	});

	it("T-108: a channel of the user stays the channel", async () => {
		const network = await startNetwork((await startBackend()).address);
		const pause = { "grpc.initial_reconnect_backoff_ms": 100, "grpc.max_reconnect_backoff_ms": 100 };
		const target = `${HOST}:${network.address.port}`;
		const channelOverride = new grpc.Channel(target, grpc.credentials.createInsecure(), pause);
		const client = await startClient("api", network, { protocol: { channelOptions: { channelOverride } } });
		await network.cut();
		await expect(client.request("GetUser", REQUEST)).rejects.toEqual(UNAVAILABLE);
		await expect(client.request("GetUser", REQUEST)).rejects.toEqual(UNAVAILABLE);
		await network.restore();
		// It connects again when its own pause is over
		const texts: string[] = [];
		const ask = () => client.request("GetUser", REQUEST).then(() => "answer", String);
		while (texts.at(-1) !== "answer" && !texts.at(-1)?.includes("shut down")) texts.push(await ask());
		expect(texts.at(-1)).toBe("answer");
	});

	it("T-108: a kept proxy and a kept client work again in the next scenario", async () => {
		const address = await newAddress();
		const backend = unaryServer("backend", { listenAddress: address });
		const proxy = unaryServer("proxy", { ...kept, targetAddress: address });
		const direct = unaryClient("direct", { address }, kept);
		const through = unaryClient("through", proxy, kept);
		const components = [backend, proxy, direct, through];
		const get = testCase("get", (test) => {
			test
				.use(backend)
				.onRequest("GetUser", { times: 2 })
				.mockResponse(({ payload }) => ({ payload }));
			for (const client of [direct, through]) {
				test.use(client).request("GetUser", REQUEST);
				test
					.use(client)
					.onResponse("GetUser")
					.assert(({ payload }) => Object(payload).user_id === 1);
			}
		});
		for (const name of ["first", "second", "third"]) {
			const { passed, error, testCases } = await scenario({ name, components }).run(get);
			expect(passed, [error, testCases[0].error].join("\n")).toBe(true);
			// Other systems go on while the backend is down
			expect((await callPlain(addressOf(proxy)(), "GetUser", REQUEST.payload)).status.code).toBe(14);
			await expect(direct.request("GetUser", REQUEST)).rejects.toEqual(UNAVAILABLE);
		}
	});
});
