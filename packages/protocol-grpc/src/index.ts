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

export { type LoadedSchema, loadGrpcSchema } from "./schema-loader";
export type { GrpcStreamClientAdapter, GrpcStreamServerAdapter } from "./stream.adapters";
export { createGrpcStreamProtocol, GrpcStreamProtocol } from "./stream.protocol";
export type * from "./types";
export type { GrpcUnaryClientAdapter, GrpcUnaryServerAdapter } from "./unary.adapters";
export { createGrpcUnaryProtocol, GrpcUnaryProtocol } from "./unary.protocol";
