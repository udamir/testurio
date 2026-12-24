/**
 * What becomes of the status, metadata and trailers of a unary call.
 */

import type { GrpcAnswer } from "@testurio/protocol-grpc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import {
	callPlain,
	metadataOf,
	type PlainServer,
	startPlainServer,
	TEST_PROTO,
	TEST_SERVICE,
	unaryClient,
	unaryServer,
} from "../helpers/grpc-peers";
import { act, runCase, warningsOf } from "../helpers/run-case";

const NOT_FOUND = { code: grpc.status.NOT_FOUND, details: "no such user" };
const RICH_DETAILS = Buffer.from([0, 1, 2, 250, 255]);
const REQUEST = { payload: { user_id: 1 } };

describe("status of a gRPC call", () => {
	const servers: PlainServer[] = [];
	afterEach(() => {
		for (const server of servers.splice(0)) server.stop();
	});

	async function startBackend(getUser: grpc.handleUnaryCall<unknown, unknown>): Promise<PlainServer> {
		const server = await startPlainServer(TEST_PROTO, TEST_SERVICE, { GetUser: getUser });
		servers.push(server);
		return server;
	}

	const refuse: grpc.handleUnaryCall<unknown, unknown> = (_, answer) =>
		answer({ ...NOT_FOUND, metadata: metadataOf([["x-reason", "deleted"]]) });

	it("T-GRP-01 gives a failed status to the hook with a handler", async () => {
		const client = unaryClient("client", await startBackend(refuse));
		let received: unknown;

		const result = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser").assert((response) => {
				received = response;
				const { code, details, trailers } = response;
				return code === 5 && details === "no such user" && trailers?.["x-reason"] === "deleted";
			});
		});

		expect(result.error).toBeUndefined();
		expect(received).toEqual({ ...NOT_FOUND, metadata: {}, trailers: { "x-reason": "deleted" } });
	});

	it("T-GRP-02 fails the step when no handler looks at the status", async () => {
		const client = unaryClient("client", await startBackend(refuse));
		const withoutHook = await runCase([client], (test) => test.use(client).request("GetUser", REQUEST));
		const withoutHandler = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser");
		});

		for (const { failure, error } of [withoutHook, withoutHandler]) {
			expect(failure).toMatchObject({ code: "ERR_REQUEST_FAILED", error: { details: { code: 5 } } });
			expect(error).toContain("5 NOT_FOUND: no such user");
		}
	});

	it("T-GRP-02 names the status when a handler expects a message", async () => {
		const client = unaryClient("client", await startBackend(refuse));
		const result = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser").assert(({ payload }) => (payload as { name: string }).name === "Ann");
		});

		expect(result.failure?.code).toBe("ERR_HANDLER_THREW");
		expect(result.error).toContain("The answer was: 5 NOT_FOUND: no such user");
	});

	it("T-GRP-03 gives metadata, message and trailers of an OK answer", async () => {
		const backend = await startBackend((call, answer) => {
			call.sendMetadata(metadataOf([["x-request-id", "r-1"]]));
			answer(null, { user_id: 1, name: "Ann" }, metadataOf([["x-time", "12"]]));
		});
		const client = unaryClient("client", backend);
		let received: unknown;

		const result = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser").assert((response) => {
				received = response;
				return true;
			});
		});

		expect(result.error).toBeUndefined();
		expect(received).toEqual({
			code: 0,
			details: "OK",
			payload: { user_id: 1, name: "Ann", email: "" },
			metadata: { "x-request-id": "r-1" },
			trailers: { "x-time": "12" },
		});
	});

	it("T-GRP-04 lets a mock answer with a status", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);
		let received: unknown;

		const result = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(() => ({ code: 7, details: "no", trailers: { "x-role": "guest" } }));
			api.onResponse("GetUser").assert((response) => {
				received = response;
				return true;
			});
		});

		expect(result.error).toBeUndefined();
		expect(received).toEqual({ code: 7, details: "no", metadata: {}, trailers: { "x-role": "guest" } });
	});

	it("T-GRP-04 refuses a mock answer with a status and a message", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);

		const result = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(() => ({ code: 7, payload: { name: "Ann" } }));
			api.onResponse("GetUser").assert(({ code }) => code === grpc.status.INTERNAL);
		});

		expect(result.failure).toMatchObject({ code: "ERR_INVALID_ANSWER", error: { details: { component: "server" } } });
	});

	it.each([
		[7, "not allowed"],
		[14, "try later"],
		[4, "too slow"],
		[5, "пользователь не найден: 50% ✓"],
	])("T-GRP-05 passes status %i of the backend through a proxy", async (code, details) => {
		const backend = await startBackend((call, answer) => {
			call.sendMetadata(metadataOf([["x-request-id", "r-1"]]));
			answer({ code, details, metadata: metadataOf([["grpc-status-details-bin", RICH_DETAILS]]) });
		});
		const proxy = unaryServer("proxy", { targetAddress: backend.address });
		let received: Awaited<ReturnType<typeof callPlain>> | undefined;

		const result = await runCase([proxy], (test) => {
			test.use(proxy).onRequest("GetUser");
			act(test, async () => {
				received = await callPlain(proxy.address, "GetUser", { user_id: 1 });
			});
		});

		expect(result.error).toBeUndefined();
		expect(received?.status).toMatchObject({ code, details });
		expect(received?.status.metadata.get("grpc-status-details-bin")).toEqual([RICH_DETAILS]);
		expect(received?.metadata?.get("x-request-id")).toEqual(["r-1"]);
	});

	it("T-GRP-06 answers UNAVAILABLE when the backend of a proxy is down", async () => {
		const backend = await startBackend(refuse);
		backend.stop();
		const proxy = unaryServer("proxy", { targetAddress: backend.address });
		const client = unaryClient("client", proxy);
		let received: GrpcAnswer | undefined;

		const result = await runCase([proxy, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			test.use(proxy).onRequest("GetUser");
			api.onResponse("GetUser").assert((response) => {
				received = response;
				return true;
			});
		});

		expect(received?.code).toBe(grpc.status.UNAVAILABLE);
		expect(result.failure).toMatchObject({ code: "ERR_UPSTREAM", error: { details: { component: "proxy" } } });
	});

	it("T-GRP-06 answers INTERNAL when a hook of a proxy throws", async () => {
		const backend = await startBackend(refuse);
		const proxy = unaryServer("proxy", { targetAddress: backend.address });
		const client = unaryClient("client", proxy);
		let received: GrpcAnswer | undefined;

		const result = await runCase([proxy, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			test
				.use(proxy)
				.onRequest("GetUser")
				.proxy(() => {
					throw new Error("broken hook");
				});
			api.onResponse("GetUser").assert((response) => {
				received = response;
				return true;
			});
		});

		expect(received?.code).toBe(grpc.status.INTERNAL);
		expect(received?.details).toContain("broken hook");
		expect(result.failure?.code).toBe("ERR_HANDLER_THREW");
		expect(backend.calls()).toBe(0);
	});

	it("T-GRP-24 ends the handlers of a mock when the client cancels", async () => {
		const server = unaryServer("server");
		let startedAt = 0;
		let duration = 0;

		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("GetUser")
				.delay(500)
				.mockResponse(() => {
					duration = performance.now() - startedAt;
					return { payload: {} };
				});
			act(test, async () => {
				startedAt = performance.now();
				// Not before the mock has the request
				const cancel = (call: grpc.ClientUnaryCall) => setTimeout(() => call.cancel(), 100);
				const { status } = await callPlain(server.address, "GetUser", { user_id: 1 }, { onCall: cancel });
				expect(status.code).toBe(grpc.status.CANCELLED);
				await vi.waitFor(() => expect(duration).toBeGreaterThan(0));
			});
		});

		expect(result.error).toBeUndefined();
		expect(warningsOf(result)).toEqual([]);
		expect(duration).toBeLessThan(450);
	});
});
