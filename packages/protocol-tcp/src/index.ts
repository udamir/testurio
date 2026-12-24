/**
 * TCP Protocol for Testurio
 *
 * Provides TCP protocol support for custom binary/text protocols.
 *
 * @example
 * ```typescript
 * import { TestScenario, AsyncServer } from 'testurio';
 * import { TcpProtocol, type TcpServiceDefinition } from '@testurio/protocol-tcp';
 *
 * interface MyTcpService extends TcpServiceDefinition {
 *   clientMessages: {
 *     Request: { data: string };
 *   };
 *   serverMessages: {
 *     Response: { result: string };
 *   };
 * }
 *
 * const server = new AsyncServer('backend', {
 *   listenAddress: { host: 'localhost', port: 9000 },
 *   protocol: new TcpProtocol<MyTcpService>(),
 * });
 * ```
 */

export {
	type FramingConfig,
	type FramingResult,
	frameMessage,
	processIncomingBuffer,
	readLength,
	writeLength,
} from "./framing";
export type { TcpClientAdapter, TcpServerAdapter } from "./tcp.adapters";

// Export TCP client/server classes
export { TcpClient, type TcpClientConfig } from "./tcp.client";
export { createTcpProtocol, TcpProtocol } from "./tcp.protocol";
export { TcpServer, type TcpServerConfig } from "./tcp.server";
export type { TcpSocket, TcpSocketCallbacks, TcpSocketConfig } from "./tcp.socket";

// Export TCP-specific types
export type { TcpConnectionContext, TcpProtocolOptions, TcpServiceDefinition } from "./types";
