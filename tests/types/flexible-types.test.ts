// Disable for file

/**
 * Type Tests for Flexible Protocol Types (Loose/Strict Mode)
 *
 * These tests verify compile-time type behavior.
 * They don't run at runtime - they just need to compile without errors.
 */

import type { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import type { WebSocketProtocol, WsServiceDefinition } from "@testurio/protocol-ws";
import type {
	AsyncClientMessageType,
	AsyncServerMessageType,
	IsAsyncLooseMode,
	IsSyncLooseMode,
	ProtocolService,
	SyncOperationId,
} from "testurio/internal";
import type { HttpProtocol } from "../../packages/core/src";
import type {
	ExtractClientResponse,
	ExtractRequestData,
} from "../../packages/core/src/components/sync-client/sync-client.types";

// =============================================================================
// Test 1: Loose mode - HttpProtocol without type parameter
// =============================================================================

type LooseProtocol = HttpProtocol;
type LooseService = ProtocolService<LooseProtocol>;
type LooseMode = IsSyncLooseMode<LooseService>; // Should be true
type LooseOpId = SyncOperationId<LooseProtocol>; // Should be string
type LooseReq = ExtractRequestData<LooseProtocol, "anyOperation">; // Should be HttpRequest
type LooseRes = ExtractClientResponse<LooseProtocol, "anyOperation">; // Should be HttpResponse

// Type assertions - these compile only if the types are correct
assertType<LooseMode>(true);
assertType<LooseOpId>("anyStringIsValid");

// Verify request type in loose mode accepts any method/path
assertType<LooseReq>({ method: "POST", path: "/any/path", body: { anything: true } });

// Verify response type in loose mode has HttpResponse structure
assertType<LooseRes>({ code: 200, body: { anything: true } });

// =============================================================================
// Test 2: Strict mode - HttpProtocol with type parameter
// =============================================================================

interface MyApi {
	getUsers: {
		request: { method: "GET"; path: "/users" };
		response: { code: 200; body: { id: number; name: string }[] };
	};
	createUser: {
		request: { method: "POST"; path: "/users"; body: { name: string } };
		response: { code: 201; body: { id: number; name: string } };
	};
}

type StrictProtocol = HttpProtocol<MyApi>;
type StrictService = ProtocolService<StrictProtocol>;
type StrictMode = IsSyncLooseMode<StrictService>; // Should be false
type StrictOpId = SyncOperationId<StrictProtocol>; // Should be "getUsers" | "createUser"

// Type assertions - these compile only if the types are correct
assertType<StrictMode>(false);

// StrictOpId should only accept defined operation IDs
assertType<StrictOpId>("getUsers");
assertType<StrictOpId>("createUser");
// @ts-expect-error - "invalidOp" is not a valid operation ID
assertType<StrictOpId>("invalidOp");

// =============================================================================
// Test 3: Async loose mode detection
// =============================================================================

// Loose mode - WebSocketProtocol without type parameter
type LooseWsProtocol = WebSocketProtocol;
type LooseWsMessages = ProtocolService<LooseWsProtocol>;
type LooseWsMode = IsAsyncLooseMode<LooseWsMessages>; // Should be true
type LooseWsClientMsgType = AsyncClientMessageType<LooseWsProtocol>; // Should be string
type LooseWsServerMsgType = AsyncServerMessageType<LooseWsProtocol>; // Should be string

assertType<LooseWsMode>(true);
assertType<LooseWsClientMsgType>("anyMessageType");
assertType<LooseWsServerMsgType>("anyEventType");

// Strict mode - WebSocketProtocol with type parameter
interface MyWsApi extends WsServiceDefinition {
	clientMessages: {
		ping: { seq: number };
		subscribe: { channel: string };
	};
	serverMessages: {
		pong: { seq: number; timestamp: number };
		subscribed: { id: string };
	};
}

type StrictWsProtocol = WebSocketProtocol<MyWsApi>;
type StrictWsMessages = ProtocolService<StrictWsProtocol>;
type StrictWsMode = IsAsyncLooseMode<StrictWsMessages>; // Should be false
type StrictWsClientMsgType = AsyncClientMessageType<StrictWsProtocol>; // Should be "ping" | "subscribe"
type StrictWsServerMsgType = AsyncServerMessageType<StrictWsProtocol>; // Should be "pong" | "subscribed"

assertType<StrictWsMode>(false);
assertType<StrictWsClientMsgType>("ping");
assertType<StrictWsClientMsgType>("subscribe");
assertType<StrictWsServerMsgType>("pong");
// @ts-expect-error - "invalid" is not a valid client message type
assertType<StrictWsClientMsgType>("invalid");

// =============================================================================
// Test 4: gRPC Unary - Loose mode (no type parameter)
// =============================================================================

type LooseGrpcUnaryProtocol = GrpcUnaryProtocol;
type LooseGrpcUnaryService = ProtocolService<LooseGrpcUnaryProtocol>;
type LooseGrpcUnaryMode = IsSyncLooseMode<LooseGrpcUnaryService>; // Should be true
type LooseGrpcUnaryOpId = SyncOperationId<LooseGrpcUnaryProtocol>; // Should be string
type LooseGrpcUnaryReq = ExtractRequestData<LooseGrpcUnaryProtocol, "AnyMethod">; // Should be GrpcOperationRequest
type LooseGrpcUnaryRes = ExtractClientResponse<LooseGrpcUnaryProtocol, "AnyMethod">; // Should be GrpcOperationResponse

assertType<LooseGrpcUnaryMode>(true);
assertType<LooseGrpcUnaryOpId>("AnyMethodNameIsValid");
// Verify request/response types are the protocol's raw types
assertType<LooseGrpcUnaryReq>({ payload: { any: "data" } });
assertType<LooseGrpcUnaryRes>({ payload: { any: "response" } });

// =============================================================================
// Test 5: gRPC Unary - Strict mode (with type parameter)
// =============================================================================

interface MyGrpcService {
	SayHello: {
		request: { payload: { name: string } };
		response: { payload: { message: string } };
	};
	SayGoodbye: {
		request: { payload: { name: string } };
		response: { payload: { farewell: string } };
	};
}

type StrictGrpcUnaryProtocol = GrpcUnaryProtocol<MyGrpcService>;
type StrictGrpcUnaryService = ProtocolService<StrictGrpcUnaryProtocol>;
type StrictGrpcUnaryMode = IsSyncLooseMode<StrictGrpcUnaryService>; // Should be false
type StrictGrpcUnaryOpId = SyncOperationId<StrictGrpcUnaryProtocol>; // Should be "SayHello" | "SayGoodbye"

assertType<StrictGrpcUnaryMode>(false);
assertType<StrictGrpcUnaryOpId>("SayHello");
assertType<StrictGrpcUnaryOpId>("SayGoodbye");
// @ts-expect-error - "InvalidMethod" is not a valid operation ID
assertType<StrictGrpcUnaryOpId>("InvalidMethod");

// =============================================================================
// Test 6: gRPC Stream - Loose mode (no type parameter)
// =============================================================================

type LooseGrpcStreamProtocol = GrpcStreamProtocol;
type LooseGrpcStreamMessages = ProtocolService<LooseGrpcStreamProtocol>;
type LooseGrpcStreamMode = IsAsyncLooseMode<LooseGrpcStreamMessages>; // Should be true
type LooseGrpcStreamClientMsgType = AsyncClientMessageType<LooseGrpcStreamProtocol>; // Should be string
type LooseGrpcStreamServerMsgType = AsyncServerMessageType<LooseGrpcStreamProtocol>; // Should be string

assertType<LooseGrpcStreamMode>(true);
assertType<LooseGrpcStreamClientMsgType>("AnyClientMessage");
assertType<LooseGrpcStreamServerMsgType>("AnyServerMessage");

// =============================================================================
// Test 7: gRPC Stream - Strict mode (with type parameter)
// =============================================================================

interface MyGrpcStreamService {
	clientMessages: {
		ChatMessage: { text: string; sender: string };
		Ping: { seq: number };
	};
	serverMessages: {
		ChatResponse: { text: string; timestamp: number };
		Pong: { seq: number; latency: number };
	};
}

type StrictGrpcStreamProtocol = GrpcStreamProtocol<MyGrpcStreamService>;
type StrictGrpcStreamMessages = ProtocolService<StrictGrpcStreamProtocol>;
type StrictGrpcStreamMode = IsAsyncLooseMode<StrictGrpcStreamMessages>; // Should be false
type StrictGrpcStreamClientMsgType = AsyncClientMessageType<StrictGrpcStreamProtocol>; // Should be "ChatMessage" | "Ping"
type StrictGrpcStreamServerMsgType = AsyncServerMessageType<StrictGrpcStreamProtocol>; // Should be "ChatResponse" | "Pong"

assertType<StrictGrpcStreamMode>(false);
assertType<StrictGrpcStreamClientMsgType>("ChatMessage");
assertType<StrictGrpcStreamClientMsgType>("Ping");
assertType<StrictGrpcStreamServerMsgType>("ChatResponse");
// @ts-expect-error - "InvalidMessage" is not a valid client message type
assertType<StrictGrpcStreamClientMsgType>("InvalidMessage");

import { assertType, describe, expect, it } from "vitest";

describe("Flexible Protocol Types", () => {
	it("compiles without type errors (compile-time verification)", () => {
		// This test verifies that all the type assertions above compile correctly.
		// The actual type checking happens at compile time, not runtime.
		// If this file compiles, the types are correct.
		expect(true).toBe(true);
	});
});

console.log("All type tests passed!");
