/**
 * gRPC Protocol Package
 *
 * Provides gRPC protocol implementations for testurio:
 * - GrpcUnaryProtocol: Synchronous request/response (unary calls)
 * - GrpcStreamProtocol: Streams of all three shapes
 *
 * @example
 * ```typescript
 * import { GrpcUnaryProtocol, GrpcStreamProtocol } from '@testurio/protocol-grpc';
 *
 * // Unary protocol for request/response
 * const unaryProtocol = new GrpcUnaryProtocol({ protoPath: 'service.proto' });
 *
 * // Stream protocol for client, server and bidirectional streams
 * const streamProtocol = new GrpcStreamProtocol({ protoPath: 'stream.proto', methodName: 'Chat' });
 * ```
 */

export * from "./credentials";
export * from "./metadata";
export * from "./schema-loader";
export * from "./stream.adapters";
export * from "./stream.protocol";
export * from "./types";
export * from "./unary.adapters";
export * from "./unary.protocol";
