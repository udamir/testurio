/**
 * gRPC Error Scenarios Integration Tests
 *
 * Tests error handling for gRPC protocol (unary).
 */

import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { Client, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";

// ============================================================================
// Proto Schema Setup
// ============================================================================

const TEST_PROTO = "tests/proto/test-service.proto";
const TEST_SERVICE = "test.v1.TestService";

// Service type definition
interface TestService {
	GetUser: {
		request: { payload: { user_id: number } };
		response: { payload: { id: number; name: string; email: string } };
	};
}

// ============================================================================
// gRPC Error Tests
// ============================================================================

describe("gRPC Error Scenarios Integration Tests", () => {
	describe("Connection Errors", () => {
		it("should handle connection refused error", async () => {
			const port = await getFreePort();
			const client = new Client("api", {
				protocol: new GrpcUnaryProtocol<TestService>({
					protoPath: TEST_PROTO,
					serviceName: TEST_SERVICE,
				}),
				targetAddress: { host: "127.0.0.1", port },
			});

			const scenario = new TestScenario({
				name: "gRPC Connection Refused Test",
				components: [client],
			});

			const tc = testCase("Connection refused", (test) => {
				const api = test.use(client);
				api.request("GetUser", { payload: { user_id: 1 } });
				// Wait for response with timeout to properly handle the expected connection error
				api.onResponse("GetUser").timeout(2000);
			});

			const { failure, error } = (await scenario.run(tc)).testCases[0];
			expect(failure).toMatchObject({ code: "ERR_REQUEST_FAILED", error: { details: { code: 14 } } });
			expect(error).toContain(`127.0.0.1:${port}`);
		});

		it("should fail gracefully when server is unavailable", async () => {
			// This test verifies that the framework handles connection errors properly
			// by catching them and reporting test failure rather than crashing
			const port = await getFreePort();
			const client = new Client("api", {
				protocol: new GrpcUnaryProtocol<TestService>({
					protoPath: TEST_PROTO,
					serviceName: TEST_SERVICE,
				}),
				targetAddress: { host: "127.0.0.1", port },
			});

			const scenario = new TestScenario({
				name: "gRPC Unavailable Server Test",
				components: [client],
			});

			const tc = testCase("Server unavailable", (test) => {
				const api = test.use(client);
				api.request("GetUser", { payload: { user_id: 1 } });
				// Wait for response with timeout to properly handle the expected connection error
				api.onResponse("GetUser").timeout(2000);
			});

			const { failure, error } = (await scenario.run(tc)).testCases[0];
			expect(failure).toMatchObject({ code: "ERR_REQUEST_FAILED", error: { details: { code: 14 } } });
			expect(error).toContain(`127.0.0.1:${port}`);
		});
	});
});
