/**
 * gRPC Stream Disconnect Reason Integration Tests
 *
 * A plain @grpc/grpc-js server ends the stream with a given status. The tests state
 * what the disconnect hooks of AsyncClient receive and when a test case fails.
 *
 * Port allocation: the server binds to port 0, the system chooses a free port.
 */

import type { GrpcConnectionContext } from "@testurio/protocol-grpc";
import { GrpcStreamProtocol, loadGrpcSchema } from "@testurio/protocol-grpc";
import type { DisconnectReason } from "testurio";
import { AsyncClient, AsyncServer, DataSource, TestScenario, testCase } from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import { getFreePort } from "../helpers/free-port";
import { pause } from "../helpers/pause";
import { act } from "../helpers/run-case";
import { withoutPlace } from "../helpers/without-place";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

interface StreamService {
	clientMessages: {
		ping: { request_id: string; ping: { timestamp: number } };
	};
	serverMessages: {
		pong: { request_id: string; pong: { timestamp: number } };
	};
}

type ServerCall = grpc.ServerDuplexStream<unknown, unknown>;

const TEST_PROTO = "tests/proto/test-service.proto";
const STREAM_SERVICE = "test.v1.StreamTestService";
const STREAM_METHOD = "DeliveryMessage";
const PING = { request_id: "REQ-1", ping: { timestamp: 1 } };
const PONG = { request_id: "REQ-1", pong: { timestamp: 1 } };
/** Longer than a step needs to start, so the ending arrives while the test waits. */
const WHILE_WAITING_MS = 100;
/** Longer than a local round trip, so the ending arrives before the next step. */
const AFTER_ENDING_MS = 300;

const servers: grpc.Server[] = [];

/** Start a server that hands every stream to `onCall`; returns its port. */
async function startServer(onCall: (call: ServerCall) => void): Promise<number> {
	const { services } = await loadGrpcSchema(TEST_PROTO);
	const definition = services.get(STREAM_SERVICE);
	if (!definition) throw new Error(`${STREAM_SERVICE} is not in ${TEST_PROTO}`);

	const server = new grpc.Server();
	server.addService(definition, { [STREAM_METHOD]: onCall });
	servers.push(server);

	return new Promise((resolve, reject) => {
		server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (error, port) =>
			error ? reject(error) : resolve(port)
		);
	});
}

function endWith(call: ServerCall, code: grpc.status, details: string): void {
	if (code === grpc.status.OK) {
		call.end();
		return;
	}
	call.emit("error", Object.assign(new Error(details), { code, details }));
}

/** The server ends the stream some time after the first message. */
function endAfterMessage(code: grpc.status, details: string): (call: ServerCall) => void {
	return (call) => {
		call.on("data", () => setTimeout(() => endWith(call, code, details), WHILE_WAITING_MS));
	};
}

function createClient(
	port: number,
	{ name = "client", autoConnect = false } = {}
): AsyncClient<GrpcStreamProtocol<StreamService>> {
	return new AsyncClient(name, {
		autoConnect,
		protocol: new GrpcStreamProtocol<StreamService>({
			protoPath: TEST_PROTO,
			serviceName: STREAM_SERVICE,
			methodName: STREAM_METHOD,
		}),
		targetAddress: { host: "127.0.0.1", port },
	});
}

afterEach(() => {
	for (const server of servers.splice(0)) server.forceShutdown();
});

describe("gRPC Stream Disconnect Reason", () => {
	describe("waitDisconnect", () => {
		it.each([
			{ code: grpc.status.UNAUTHENTICATED, details: "wrong api-key" },
			{ code: grpc.status.ABORTED, details: "second session" },
			{ code: grpc.status.UNAVAILABLE, details: "worker stops" },
		])("should receive status $code and its message", async ({ code, details }) => {
			const client = createClient(await startServer(endAfterMessage(code, details)));
			const scenario = new TestScenario({ name: "Expected status", components: [client] });
			let received: DisconnectReason | undefined;

			const result = await scenario.run(
				testCase("server ends the stream", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream
						.waitDisconnect()
						.timeout(2000)
						.assert("status and message", (reason) => {
							received = reason;
							return reason.code === code && reason.message === details;
						});
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received?.error?.message).toBe(`${code} ${grpc.status[code]}: ${details}`);
			// The original error of the call, not a copy: it carries the trailing metadata
			expect(received?.error).toMatchObject({ code, details });
			expect(received?.error).toHaveProperty("metadata");
		});

		it("should receive OK without an error", async () => {
			const client = createClient(await startServer(endAfterMessage(grpc.status.OK, "")));
			const scenario = new TestScenario({ name: "OK", components: [client] });
			let received: DisconnectReason | undefined;

			const result = await scenario.run(
				testCase("server ends the stream", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream
						.waitDisconnect()
						.timeout(2000)
						.assert((reason) => {
							received = reason;
							return true;
						});
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received?.code).toBe(grpc.status.OK);
			expect(received?.error).toBeUndefined();
		});

		it("should accept every ending when it has no assertion", async () => {
			const client = createClient(await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "No assertion", components: [client] });

			const result = await scenario.run(
				testCase("server ends the stream", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream.waitDisconnect().timeout(2000);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
		});

		it("should fail with the assertion message when the assertion is false", async () => {
			const client = createClient(await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Assertion false", components: [client] });

			const result = await scenario.run(
				testCase("server ends the stream", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream
						.waitDisconnect()
						.timeout(2000)
						.assert("server stops", (reason) => reason.code === grpc.status.UNAVAILABLE);
				})
			);

			expect(result.passed).toBe(false);
			expect(result.testCases[0].error?.split("\n")[0]).toBe("Assertion failed: server stops");
		});

		it("should keep the received status in the step when the assertion is false", async () => {
			const client = createClient(await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Status in the report", components: [client] });

			const result = await scenario.run(
				testCase("server ends the stream", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream
						.waitDisconnect()
						.timeout(2000)
						.assert((reason) => reason.code === grpc.status.UNAVAILABLE);
				})
			);

			const step = result.testCases[0].steps.find((s) => s.type === "waitDisconnect");
			expect(step?.passed).toBe(false);
			expect(step?.metadata?.message).toEqual({ code: grpc.status.ABORTED, message: "second session" });
		});

		it("should fail with strictOrder when the disconnect happened before the step", async () => {
			const client = createClient(
				await startServer((call) => endWith(call, grpc.status.UNAUTHENTICATED, "wrong api-key"))
			);
			const scenario = new TestScenario({ name: "Too early", components: [client] });

			const result = await scenario.run(
				testCase("refused at once", (test) => {
					const stream = test.use(client);
					stream.connect();
					pause(test, AFTER_ENDING_MS);
					stream.waitDisconnect({ strictOrder: true }).timeout(2000);
				})
			);

			expect(result.passed).toBe(false);
			expect(result.testCases[0].error).toContain("Strict ordering violation");
			expect(result.testCases[0].error).toContain("Fix: remove strictOrder");
		});

		it("should receive UNAVAILABLE when the server cannot be reached", async () => {
			const port = await startServer(() => {});
			servers.splice(0).forEach((server) => {
				server.forceShutdown();
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Not reachable", components: [client] });
			let received: DisconnectReason | undefined;

			const result = await scenario.run(
				testCase("nobody listens", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.onDisconnect().assert("not reachable", (reason) => {
						received = reason;
						return reason.code === grpc.status.UNAVAILABLE;
					});
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received?.code).toBe(grpc.status.UNAVAILABLE);
		});
	});

	describe("waitDisconnect with a matcher", () => {
		const run = async (code: grpc.status, details: string) => {
			const client = createClient(await startServer(endAfterMessage(code, details)));
			const scenario = new TestScenario({ name: "Matcher", components: [client] });
			const result = await scenario.run(
				testCase("the stream ends while another step runs", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					pause(test, AFTER_ENDING_MS);
					stream.waitDisconnect({ matcher: ({ code }) => code === grpc.status.UNAVAILABLE }).timeout(200);
				})
			);
			return result.testCases[0];
		};

		it("should accept an ending before the step started", async () => {
			const { passed, error } = await run(grpc.status.UNAVAILABLE, "worker stops");

			expect(passed, error).toBe(true);
		});

		it("should fail when the stream ended for another reason", async () => {
			const { error } = await run(grpc.status.ABORTED, "second session");

			expect(withoutPlace(error)).toBe(
				'Timeout after 200ms: AsyncClient "client" waited for disconnect.\n  Arrived instead: "end of the connection" (1)\n' +
					"Errors outside of the steps:\n10 ABORTED: second session"
			);
		});
	});

	describe("onDisconnect", () => {
		it.each(["before", "after"])("should receive the status when the stream ends %s the step", async (order) => {
			const client = createClient(
				await startServer((call) => endWith(call, grpc.status.UNAUTHENTICATED, "wrong api-key"))
			);
			const scenario = new TestScenario({ name: "Any order", components: [client] });
			const received: DisconnectReason[] = [];

			const result = await scenario.run(
				testCase("refused", (test) => {
					const stream = test.use(client);
					stream.connect({ metadata: { "api-key": "wrong" } });
					if (order === "before") pause(test, AFTER_ENDING_MS);
					stream.onDisconnect().assert("refused", (reason) => {
						received.push(reason);
						return reason.code === grpc.status.UNAUTHENTICATED && reason.message === "wrong api-key";
					});
					if (order === "after") pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received).toHaveLength(1);
		});

		it("should fail the test case when the assertion is false", async () => {
			const client = createClient(await startServer((call) => endWith(call, grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Assertion false", components: [client] });

			const result = await scenario.run(
				testCase("refused", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.onDisconnect().assert("refused", (reason) => reason.code === grpc.status.UNAUTHENTICATED);
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed).toBe(false);
			expect(result.testCases[0].error?.split("\n")[0]).toBe("Assertion failed: refused");
		});

		it("should fail the test case when the assertion throws", async () => {
			const client = createClient(await startServer((call) => endWith(call, grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Assertion throws", components: [client] });

			const result = await scenario.run(
				testCase("refused", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.onDisconnect().assert((reason) => {
						throw new Error(`unexpected ${reason.message}`);
					});
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed).toBe(false);
			expect(result.testCases[0].error?.split("\n")[0]).toBe("unexpected second session");
		});

		it("should keep the received status in the step when the assertion is false", async () => {
			const client = createClient(await startServer((call) => endWith(call, grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Status in the report", components: [client] });

			const result = await scenario.run(
				testCase("refused", (test) => {
					const stream = test.use(client);
					stream.connect();
					pause(test, AFTER_ENDING_MS);
					stream.onDisconnect().assert((reason) => reason.code === grpc.status.UNAUTHENTICATED);
				})
			);

			const step = result.testCases[0].steps.find((s) => s.type === "onDisconnect");
			expect(result.passed).toBe(false);
			expect(step?.metadata?.message).toEqual({ code: grpc.status.ABORTED, message: "second session" });
		});

		it("should not be connected any more after the status", async () => {
			const client = createClient(await startServer((call) => endWith(call, grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Send after the ending", components: [client] });

			const result = await scenario.run(
				testCase("refused", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.onDisconnect();
					pause(test, AFTER_ENDING_MS);
					stream.sendMessage("ping", PING);
				})
			);

			expect(result.passed).toBe(false);
			expect(result.testCases[0].failure?.code).toBe("ERR_NOT_CONNECTED");
			expect(result.testCases[0].error).toContain("10 ABORTED: second session");
		});

		it("should not fail when the stream does not end", async () => {
			const client = createClient(await startServer((call) => call.on("data", () => call.write(PONG))));
			const scenario = new TestScenario({ name: "Nothing happens", components: [client] });
			let called = false;

			const result = await scenario.run(
				testCase("stream stays open", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.onDisconnect().assert(() => {
						called = true;
						return false;
					});
					stream.sendMessage("ping", PING);
					stream.waitEvent("pong").timeout(2000);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(called).toBe(false);
		});

		it("should tell two clients apart that one action ends", async () => {
			const calls = new Map<string, ServerCall>();
			const port = await startServer((call) => {
				calls.set(String(call.metadata.get("client")[0]), call);
				call.on("data", () => {
					for (const [name, open] of calls) endWith(open, grpc.status.UNAVAILABLE, `stop ${name}`);
				});
			});
			const first = createClient(port, { name: "first" });
			const second = createClient(port, { name: "second" });
			const scenario = new TestScenario({ name: "Two clients", components: [first, second] });
			const received: string[] = [];

			const result = await scenario.run(
				testCase("one action ends both", (test) => {
					const a = test.use(first);
					const b = test.use(second);
					a.connect({ metadata: { client: "a" } });
					b.connect({ metadata: { client: "b" } });
					pause(test, AFTER_ENDING_MS);
					a.onDisconnect().assert((reason) => {
						received.push(`a: ${reason.code} ${reason.message}`);
						return true;
					});
					b.onDisconnect().assert((reason) => {
						received.push(`b: ${reason.code} ${reason.message}`);
						return true;
					});
					a.sendMessage("ping", PING);
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received.sort()).toEqual(["a: 14 stop a", "b: 14 stop b"]);
		});

		it("should state that several streams ended, in any order", async () => {
			const calls: ServerCall[] = [];
			const port = await startServer((call) => {
				calls.unshift(call);
				call.on("data", () => {
					// One after the other, the last connection first
					calls.forEach((open, i) => {
						setTimeout(() => endWith(open, grpc.status.UNAVAILABLE, "worker stops"), 20 * i);
					});
				});
			});
			const clients = ["first", "second", "third"].map((name) => createClient(port, { name }));
			const scenario = new TestScenario({ name: "All streams", components: clients });
			const ended: string[] = [];

			const result = await scenario.run(
				testCase("one action ends all", (test) => {
					const streams = clients.map((client) => {
						const stream = test.use(client);
						stream.connect();
						stream.onDisconnect().assert((reason) => {
							ended.push(client.name);
							return reason.code === grpc.status.UNAVAILABLE;
						});
						return stream;
					});
					pause(test, AFTER_ENDING_MS);
					streams[0].sendMessage("ping", PING);
					test
						.use(new DataSource("worker", { adapter: createFakeAdapter() }))
						.exec("all streams have ended", async () => ended.length)
						.retry((count) => count < clients.length, 2000)
						.assert((count) => count === clients.length);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(ended.sort()).toEqual(["first", "second", "third"]);
		});
	});

	describe("without a disconnect hook", () => {
		it("should fail with the status when the stream ends with an error status", async () => {
			const client = createClient(
				await startServer((call) => endWith(call, grpc.status.UNAUTHENTICATED, "wrong api-key"))
			);
			const scenario = new TestScenario({ name: "Unexpected status", components: [client] });

			const result = await scenario.run(
				testCase("nobody expects it", (test) => {
					test.use(client).connect();
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed).toBe(false);
			expect(result.testCases[0].error).toBe("16 UNAUTHENTICATED: wrong api-key");
		});

		it("should reject a waiting waitEvent with the status in the message", async () => {
			const client = createClient(await startServer(endAfterMessage(grpc.status.UNAVAILABLE, "worker stops")));
			const scenario = new TestScenario({ name: "Waiting for an event", components: [client] });

			const result = await scenario.run(
				testCase("the event never comes", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream.waitEvent("pong").timeout(2000);
				})
			);

			expect(result.passed).toBe(false);
			expect(withoutPlace(result.testCases[0].error)).toMatch(
				/^Connection closed while waiting for event "pong" on AsyncClient "client": 14 UNAVAILABLE: worker stops\n/
			);
		});
	});

	describe("connection closed by the test", () => {
		it.each([
			{ name: "OK", code: grpc.status.OK, details: "" },
			{ name: "ABORTED", code: grpc.status.ABORTED, details: "client left" },
		])("should not fail when the server answers with $name", async ({ code, details }) => {
			const port = await startServer((call) => {
				call.resume();
				call.on("end", () => endWith(call, code, details));
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Own disconnect", components: [client] });

			const result = await scenario.run(
				testCase("test disconnects", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.disconnect();
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
		});

		it("should give the reason to waitDisconnect", async () => {
			const port = await startServer((call) => {
				call.resume();
				call.on("end", () => setTimeout(() => call.end(), WHILE_WAITING_MS));
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Own disconnect, waited for", components: [client] });

			const result = await scenario.run(
				testCase("test disconnects", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.disconnect();
					stream
						.waitDisconnect()
						.timeout(2000)
						.assert((reason) => reason.code === grpc.status.OK);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
		});

		it("should not take the late ending of an old connection for the new one", async () => {
			const port = await startServer((call) => {
				if (call.metadata.get("session")[0] === "old") {
					call.resume();
					call.on("end", () => endWith(call, grpc.status.ABORTED, "old connection"));
					return;
				}
				endAfterMessage(grpc.status.UNAVAILABLE, "new connection")(call);
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Reconnect", components: [client] });
			const received: (string | undefined)[] = [];

			const result = await scenario.run(
				testCase("connects again", (test) => {
					const stream = test.use(client);
					stream.onDisconnect().assert((reason) => {
						received.push(reason.message);
						return true;
					});
					stream.connect({ metadata: { session: "old" } });
					stream.disconnect();
					stream.connect({ metadata: { session: "new" } });
					pause(test, AFTER_ENDING_MS);
					stream.sendMessage("ping", PING);
					stream.waitDisconnect().timeout(2000);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received).toEqual(["new connection"]);
		});

		it.each([
			"onDisconnect",
			"waitDisconnect",
		])("should not take the late ending of the previous test case for its own: %s", async (hook) => {
			const port = await startServer((call) => {
				if (call.metadata.get("session")[0] === "old") {
					call.resume();
					call.on("end", () => setTimeout(() => endWith(call, grpc.status.ABORTED, "old"), WHILE_WAITING_MS));
					return;
				}
				endAfterMessage(grpc.status.UNAVAILABLE, "new")(call);
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Next test case", components: [client] });
			const received: (string | undefined)[] = [];
			const record = (reason: DisconnectReason): boolean => {
				received.push(reason.message);
				return true;
			};

			const result = await scenario.run([
				testCase("disconnects", (test) => {
					const stream = test.use(client);
					stream.connect({ metadata: { session: "old" } });
					stream.disconnect();
				}),
				testCase("does something else first", (test) => {
					const stream = test.use(client);
					pause(test, AFTER_ENDING_MS);
					stream.connect({ metadata: { session: "new" } });
					if (hook === "onDisconnect") stream.onDisconnect().assert(record);
					stream.sendMessage("ping", PING);
					if (hook === "waitDisconnect") stream.waitDisconnect().timeout(2000).assert(record);
					pause(test, AFTER_ENDING_MS);
				}),
			]);

			expect(result.testCases.map((tc) => tc.error)).toEqual([undefined, undefined]);
			expect(received).toEqual(["new"]);
		});

		it("should not take the late ending of its own previous run", async () => {
			const port = await startServer((call) => {
				call.resume();
				call.on("end", () => setTimeout(() => endWith(call, grpc.status.ABORTED, "old"), WHILE_WAITING_MS));
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Same test case twice", components: [client] });
			const received: (string | undefined)[] = [];
			let runs = 0;
			const repeated = testCase("runs twice", (test) => {
				const stream = test.use(client);
				stream.onDisconnect().assert((reason) => {
					received.push(reason.message);
					return true;
				});
				// The second run lets the late ending of the first one arrive before it connects
				if (++runs === 2) pause(test, AFTER_ENDING_MS);
				stream.connect();
				stream.disconnect();
			});

			const result = await scenario.run([repeated, repeated]);

			expect(result.testCases.map((tc) => tc.error)).toEqual([undefined, undefined]);
			expect(received).toEqual([]);
		});

		it("should give the late ending to a hook from init", async () => {
			const port = await startServer((call) => {
				call.resume();
				call.on("end", () => setTimeout(() => endWith(call, grpc.status.ABORTED, "old"), WHILE_WAITING_MS));
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Hook from init", components: [client] });
			const received: (string | undefined)[] = [];
			scenario.init((test) => {
				test
					.use(client)
					.onDisconnect()
					.assert((reason) => {
						received.push(reason.message);
						return true;
					});
			});

			const result = await scenario.run(
				testCase("disconnects", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.disconnect();
					pause(test, AFTER_ENDING_MS);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received).toEqual(["old"]);
		});

		it("should give the ending to a parallel test case that waits for it", async () => {
			const port = await startServer((call) => {
				call.resume();
				call.on("end", () => setTimeout(() => call.end(), AFTER_ENDING_MS));
			});
			const client = createClient(port, { autoConnect: true });
			const scenario = new TestScenario({ name: "One closes, one waits", components: [client] });

			const result = await scenario.run(
				testCase("closes and is done", (test) => test.use(client).disconnect()),
				testCase("waits", (test) => {
					test.use(client).waitDisconnect().timeout(2000);
				})
			);

			expect(result.testCases.map((tc) => tc.error)).toEqual([undefined, undefined]);
		});
	});

	describe("AsyncServer proxy", () => {
		function createProxy(port: number, backendPort: number): AsyncServer<GrpcStreamProtocol<StreamService>> {
			return new AsyncServer("proxy", {
				protocol: new GrpcStreamProtocol<StreamService>({
					protoPath: TEST_PROTO,
					serviceName: STREAM_SERVICE,
					methodName: STREAM_METHOD,
				}),
				listenAddress: { host: "127.0.0.1", port },
				targetAddress: { host: "127.0.0.1", port: backendPort },
			});
		}

		/** client -> proxy -> backend; the backend ends the stream after the first message. */
		async function runThroughProxy(code: grpc.status, details: string) {
			const proxyPort = await getFreePort();
			let reason: DisconnectReason | undefined;
			const proxy = createProxy(proxyPort, await startServer(endAfterMessage(code, details)));
			const client = createClient(proxyPort);
			const scenario = new TestScenario({ name: "Proxy", components: [proxy, client] });

			const result = await scenario.run(
				testCase("backend ends the stream", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream
						.waitDisconnect()
						.timeout(2000)
						.assert((received) => {
							reason = received;
							return true;
						});
				})
			);
			return { result, reason };
		}

		/** A client that is no testurio component; resolves with the status that it sees. */
		async function runPlainClient(port: number): Promise<grpc.StatusObject> {
			const { services } = await loadGrpcSchema(TEST_PROTO);
			const definition = services.get(STREAM_SERVICE);
			if (!definition) throw new Error(`${STREAM_SERVICE} is not in ${TEST_PROTO}`);

			const { path, requestSerialize, responseDeserialize } = definition[STREAM_METHOD];
			const client = new grpc.Client(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
			const call = client.makeBidiStreamRequest(path, requestSerialize, responseDeserialize);
			return new Promise((resolve) => {
				call.on("data", () => {});
				call.on("error", () => {});
				call.on("status", resolve);
				call.write(PING);
			});
		}

		it("should pass an error status on to a client whose disconnect hook expects it", async () => {
			const { result, reason } = await runThroughProxy(grpc.status.ABORTED, "second session");

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(reason).toMatchObject({ code: grpc.status.ABORTED, message: "second session" });
		});

		it("should not fail when the backend ends with OK", async () => {
			const { result, reason } = await runThroughProxy(grpc.status.OK, "");

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(reason?.code).toBe(grpc.status.OK);
		});

		it("should fail with the status when the client has no disconnect hook", async () => {
			const port = await getFreePort();
			const proxy = createProxy(port, await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const client = createClient(port);
			const scenario = new TestScenario({ name: "No hook", components: [proxy, client] });

			const result = await scenario.run(
				testCase("nobody expects the ending", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					act(test, () => vi.waitFor(() => expect(client.getUnhandledErrors()).toHaveLength(1), { timeout: 5000 }));
				})
			);

			expect(result.testCases[0].error).toBe("10 ABORTED: second session");
		});

		it("should fail with the status when the client is another program, which sees the status too", async () => {
			const port = await getFreePort();
			const proxy = createProxy(port, await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const scenario = new TestScenario({ name: "Other program", components: [proxy] });
			let status: grpc.StatusObject | undefined;

			const result = await scenario.run(
				testCase("nobody expects the ending", (test) => {
					const program = test.use(new DataSource("program", { adapter: createFakeAdapter() }));
					program.exec("run the program", async () => {
						status = await runPlainClient(port);
					});
				})
			);

			expect(status).toMatchObject({ code: grpc.status.ABORTED, details: "second session" });
			expect(result.testCases[0].error).toBe("10 ABORTED: second session");
		});

		it("should fail when one client expects the ending and another program sees the same one", async () => {
			const port = await getFreePort();
			const proxy = createProxy(port, await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Both", components: [proxy, client] });

			const result = await scenario.run(
				testCase("two endings, one expected", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream.waitDisconnect().timeout(2000);
					const program = test.use(new DataSource("program", { adapter: createFakeAdapter() }));
					program.exec("run the program", () => runPlainClient(port));
				})
			);

			expect(result.testCases[0].error).toBe("10 ABORTED: second session");
		});

		it("should fail when a client expects an ending of the proxy and another program sees the same one from the backend", async () => {
			const port = await getFreePort();
			const proxy = createProxy(port, await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Own ending", components: [proxy, client] });

			const result = await scenario.run(
				testCase("the proxy ends one stream, the backend the other", (test) => {
					test.use(proxy).onConnection("client");
					const stream = test.use(client);
					stream.connect();
					pause(test, 100);
					test.use(proxy).disconnect("client", { code: grpc.status.ABORTED, message: "second session" });
					stream.waitDisconnect({ matcher: ({ code }) => code === grpc.status.ABORTED }).timeout(2000);
					const program = test.use(new DataSource("program", { adapter: createFakeAdapter() }));
					program.exec("run the program", () => runPlainClient(port));
				})
			);

			expect(result.testCases[0].error).toBe("10 ABORTED: second session");
		});

		/** Another program goes through the proxy; the proxy expects endings with the code `expected`. */
		async function runWithExpectation(expected: grpc.status) {
			const port = await getFreePort();
			const proxy = createProxy(port, await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			let status: grpc.StatusObject | undefined;
			const result = await new TestScenario({ name: "Proxy expects", components: [proxy] }).run(
				testCase("the backend ends two streams", (test) => {
					test.use(proxy).onBackendDisconnect({ matcher: ({ code }) => code === expected });
					const program = test.use(new DataSource("program", { adapter: createFakeAdapter() }));
					program.exec("run the program", async () => {
						status = await runPlainClient(port);
						await runPlainClient(port);
					});
				})
			);
			return { error: result.testCases[0].error, status };
		}

		it("should not fail when the proxy expects the endings that another program gets", async () => {
			const { error, status } = await runWithExpectation(grpc.status.ABORTED);

			expect(error).toBeUndefined();
			expect(status).toMatchObject({ code: grpc.status.ABORTED, details: "second session" });
		});

		it("should fail when the proxy expects another ending", async () => {
			const { error } = await runWithExpectation(grpc.status.UNAVAILABLE);

			expect(error).toContain("10 ABORTED: second session");
		});

		it("should count an ending once that the proxy and the client expect", async () => {
			const port = await getFreePort();
			const proxy = createProxy(port, await startServer(endAfterMessage(grpc.status.ABORTED, "second session")));
			const client = createClient(port);
			let expected = true;
			const result = await new TestScenario({ name: "Both expect", components: [proxy, client] }).run(
				testCase("the second ending is not expected", (test) => {
					test.use(proxy).onBackendDisconnect({ matcher: () => expected });
					const stream = test.use(client);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream.waitDisconnect({ matcher: () => true }).timeout(2000);
					const program = test.use(new DataSource("program", { adapter: createFakeAdapter() }));
					program.exec("run the program", async () => {
						expected = false;
						await runPlainClient(port);
					});
				})
			);

			expect(result.testCases[0].error).toBe("10 ABORTED: second session");
		});

		it("should refuse onBackendDisconnect() of a server that is no proxy", async () => {
			const port = await getFreePort();
			const server = new AsyncServer("server", {
				protocol: new GrpcStreamProtocol<StreamService>({
					protoPath: TEST_PROTO,
					serviceName: STREAM_SERVICE,
					methodName: STREAM_METHOD,
				}),
				listenAddress: { host: "127.0.0.1", port },
			});
			const result = await new TestScenario({ name: "No proxy", components: [server] }).run(
				testCase("a mock has no backend", (test) => test.use(server).onBackendDisconnect())
			);

			expect(result.testCases[0].error).toContain("needs a proxy");
		});

		it("should fail when the proxy refuses a client and another program sees the same ending from the backend", async () => {
			const port = await getFreePort();
			const backendPort = await startServer(endAfterMessage(grpc.status.UNAVAILABLE, "no route"));
			const proxy = new AsyncServer("proxy", {
				protocol: new GrpcStreamProtocol<StreamService>({
					protoPath: TEST_PROTO,
					serviceName: STREAM_SERVICE,
					methodName: STREAM_METHOD,
				}),
				listenAddress: { host: "127.0.0.1", port },
				targetAddress: (context) =>
					(context as GrpcConnectionContext).metadata["client-id"]
						? { code: grpc.status.UNAVAILABLE, message: "no route" }
						: { host: "127.0.0.1", port: backendPort },
			});
			const client = createClient(port);
			const scenario = new TestScenario({ name: "Refused route", components: [proxy, client] });

			const result = await scenario.run(
				testCase("the proxy ends one stream, the backend the other", (test) => {
					const stream = test.use(client);
					stream.connect({ metadata: { "client-id": "c-1" } });
					stream.waitDisconnect({ matcher: ({ code }) => code === grpc.status.UNAVAILABLE }).timeout(2000);
					const program = test.use(new DataSource("program", { adapter: createFakeAdapter() }));
					program.exec("run the program", () => runPlainClient(port));
				})
			);

			expect(result.testCases[0].error).toBe("14 UNAVAILABLE: no route");
		});

		it("should open the backend stream with the metadata of the client, also binary and repeated values", async () => {
			const port = await getFreePort();
			let received: grpc.Metadata | undefined;
			const backendPort = await startServer((call) => {
				received = call.metadata;
				call.on("data", () => call.write(PONG));
			});
			const [proxy, client] = [createProxy(port, backendPort), createClient(port)];
			const scenario = new TestScenario({ name: "Metadata", components: [proxy, client] });
			const token = Buffer.from([0, 128, 255]);

			const result = await scenario.run(
				testCase("the backend sees the metadata", (test) => {
					const stream = test.use(client);
					stream.connect({ metadata: { "client-id": "c-1", tag: ["a", "b"], "token-bin": token } });
					stream.sendMessage("ping", PING);
					stream.waitEvent("pong").timeout(2000);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
			expect(received?.get("client-id")).toEqual(["c-1"]);
			// HTTP/2 joins repeated names on the way
			expect(received?.get("tag").join(", ")).toBe("a, b");
			expect(received?.get("token-bin")).toEqual([token]);
		});

		it("should pass the events on before the ending, also those whose hook takes time", async () => {
			const port = await getFreePort();
			const backendPort = await startServer((call) => {
				call.on("data", () => {
					call.write(PONG);
					endWith(call, grpc.status.ABORTED, "second session");
				});
			});
			const [proxy, client] = [createProxy(port, backendPort), createClient(port)];
			const scenario = new TestScenario({ name: "Slow hook", components: [proxy, client] });

			const result = await scenario.run(
				testCase("the last event is not lost", (test) => {
					const [middle, stream] = [test.use(proxy), test.use(client)];
					middle.onEvent("pong").delay(WHILE_WAITING_MS);
					stream.connect();
					stream.sendMessage("ping", PING);
					stream.waitEvent("pong").timeout(2000);
					stream.waitDisconnect({ matcher: ({ code }) => code === grpc.status.ABORTED }).timeout(2000);
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
		});
	});

	it("should deliver messages sent directly before the status", async () => {
		const port = await startServer((call) => {
			call.on("data", () =>
				setTimeout(() => {
					call.write(PONG);
					endWith(call, grpc.status.ABORTED, "after the last message");
				}, WHILE_WAITING_MS)
			);
		});
		const client = createClient(port);
		const scenario = new TestScenario({ name: "Data before status", components: [client] });

		const result = await scenario.run(
			testCase("last message", (test) => {
				const stream = test.use(client);
				stream.connect();
				stream.onDisconnect().assert((reason) => reason.code === grpc.status.ABORTED);
				stream.sendMessage("ping", PING);
				stream.waitEvent("pong").timeout(2000);
			})
		);

		expect(result.passed, result.testCases[0].error).toBe(true);
	});

	it("should give two parallel test cases on one client their own hook result", async () => {
		const port = await startServer((call) => {
			setTimeout(() => endWith(call, grpc.status.UNAVAILABLE, "worker stops"), AFTER_ENDING_MS);
		});
		const client = createClient(port, { autoConnect: true });
		const scenario = new TestScenario({ name: "Parallel test cases", components: [client] });

		const result = await scenario.run(
			testCase("expects UNAVAILABLE", (test) => {
				test
					.use(client)
					.waitDisconnect()
					.timeout(2000)
					.assert("stops", (reason) => reason.code === grpc.status.UNAVAILABLE);
			}),
			testCase("expects ABORTED", (test) => {
				test
					.use(client)
					.waitDisconnect()
					.timeout(2000)
					.assert("aborted", (reason) => reason.code === grpc.status.ABORTED);
			})
		);

		const byName = new Map(result.testCases.map((tc) => [tc.name, tc]));
		expect(byName.get("expects UNAVAILABLE")?.error).toBeUndefined();
		expect(byName.get("expects UNAVAILABLE")?.passed).toBe(true);
		expect(byName.get("expects ABORTED")?.passed).toBe(false);
		expect(byName.get("expects ABORTED")?.error?.split("\n")[0]).toBe("Assertion failed: aborted");
	});

	describe("parallel test cases on one client", () => {
		const stopLater = (call: ServerCall): void => {
			setTimeout(() => endWith(call, grpc.status.UNAVAILABLE, "worker stops"), AFTER_ENDING_MS);
		};

		it("should fail the one without a disconnect hook", async () => {
			const client = createClient(await startServer(stopLater), { autoConnect: true });
			const scenario = new TestScenario({ name: "One expects it", components: [client] });
			const expecting = testCase("expects it", (test) => {
				test.use(client).waitDisconnect().timeout(2000);
				pause(test, AFTER_ENDING_MS);
			});
			const unaware = testCase("does not expect it", (test) => {
				test.use(client);
				pause(test, 2 * AFTER_ENDING_MS);
			});

			const result = await scenario.run(expecting, unaware);

			const failed = result.testCases.find((tc) => tc.name === "does not expect it");
			expect(failed?.passed).toBe(false);
			expect(withoutPlace(failed?.error)).toBe("14 UNAVAILABLE: worker stops");
			expect(result.testCases.find((tc) => tc.name === "expects it")?.error).toBeUndefined();
			// The error belongs to this test case only
			expect(client.getUnhandledErrorEntries().map((entry) => entry.testCaseId)).toEqual([unaware.testCaseId]);
		});

		it("should not fail any when a hook from init expects it", async () => {
			const client = createClient(await startServer(stopLater), { autoConnect: true });
			const scenario = new TestScenario({ name: "init expects it", components: [client] });
			scenario.init((test) => {
				test.use(client).onDisconnect();
			});
			const unaware = (name: string) =>
				testCase(name, (test) => {
					test.use(client);
					pause(test, 2 * AFTER_ENDING_MS);
				});

			const result = await scenario.run(unaware("first"), unaware("second"));

			expect(result.testCases.map((tc) => tc.error)).toEqual([undefined, undefined]);
		});

		it("should not assign the error to a test case that is finished", async () => {
			const client = createClient(await startServer(stopLater), { autoConnect: true });
			const scenario = new TestScenario({ name: "Finished before the ending", components: [client] });

			const result = await scenario.run([
				testCase("finished", (test) => {
					test.use(client);
				}),
				testCase("expects it", (test) => {
					test.use(client).waitDisconnect().timeout(2000);
				}),
			]);

			expect(result.testCases.map((tc) => tc.error)).toEqual([undefined, undefined]);
			expect(client.getUnhandledErrorEntries()).toEqual([]);
		});

		it("should assign a failing onDisconnect handler to its test case", async () => {
			const client = createClient(await startServer(stopLater), { autoConnect: true });
			const scenario = new TestScenario({ name: "One handler fails", components: [client] });
			const handling = (name: string, passes: boolean) =>
				testCase(name, (test) => {
					test
						.use(client)
						.onDisconnect()
						.assert(() => passes);
					pause(test, 2 * AFTER_ENDING_MS);
				});
			const failing = handling("fails", false);

			const result = await scenario.run(handling("passes", true), failing);

			expect(result.testCases.find((tc) => tc.name === "fails")?.error?.split("\n")[0]).toBe("Assertion failed");
			expect(client.getUnhandledErrorEntries().map((entry) => entry.testCaseId)).toEqual([failing.testCaseId]);
		});
	});
});
