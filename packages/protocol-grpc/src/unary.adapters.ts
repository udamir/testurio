/**
 * gRPC Unary Protocol Adapters
 *
 * Server and client adapters for gRPC unary (request/response) protocol.
 */

import * as grpc from "@grpc/grpc-js";
import type { ISyncClientAdapter, ISyncServerAdapter, RequestOptions, RequestOutcome } from "testurio";
import { createClientCredentials, createServerCredentials, type TlsConfig } from "./credentials";
import { createGrpcMetadata, extractGrpcMetadata } from "./metadata";
import { shutdownServer } from "./shutdown";
import type {
	GrpcClientMethods,
	GrpcOperationRequest,
	GrpcOperationResponse,
	GrpcUnaryClientMethod,
	GrpcUnaryRequestOptions,
} from "./types";
import { hasGrpcStatus, hasPayload } from "./types";

// =============================================================================
// Server Adapter
// =============================================================================

/** null for a request that no hook answered or that a hook dropped. The bare response is the older form. */
function responseOf(
	result: RequestOutcome<GrpcOperationResponse> | GrpcOperationResponse | null
): GrpcOperationResponse | null {
	if (!result || !("kind" in result)) return result;
	return result.kind === "answer" ? result.response : null;
}

/**
 * gRPC Unary Server Adapter
 *
 * Wraps grpc.Server instance for unary request/response calls.
 */
export class GrpcUnaryServerAdapter implements ISyncServerAdapter {
	private server: grpc.Server;
	private requestHandler?: (
		messageType: string,
		request: GrpcOperationRequest
	) => Promise<RequestOutcome<GrpcOperationResponse> | GrpcOperationResponse | null>;

	constructor(server: grpc.Server) {
		this.server = server;
	}

	/**
	 * Create and start gRPC unary server adapter
	 */
	static async create(
		host: string,
		port: number,
		serviceDefinitions: Map<string, grpc.ServiceDefinition>,
		tls?: TlsConfig
	): Promise<GrpcUnaryServerAdapter> {
		return new Promise((resolve, reject) => {
			const server = new grpc.Server();
			const adapter = new GrpcUnaryServerAdapter(server);

			// Add service implementations
			const addedServices = new Set<grpc.ServiceDefinition>();
			for (const [_serviceName, serviceDefinition] of serviceDefinitions) {
				if (addedServices.has(serviceDefinition)) continue;
				addedServices.add(serviceDefinition);

				const implementation = adapter.createServiceImplementation(serviceDefinition);
				server.addService(serviceDefinition, implementation);
			}

			const credentials = createServerCredentials(tls);

			server.bindAsync(`${host}:${port}`, credentials, (err, _port) => {
				if (err) {
					reject(err);
					return;
				}
				resolve(adapter);
			});
		});
	}

	private createServiceImplementation(serviceDefinition: grpc.ServiceDefinition): grpc.UntypedServiceImplementation {
		const implementation: grpc.UntypedServiceImplementation = {};

		for (const [methodName, methodDefinition] of Object.entries(serviceDefinition)) {
			if (!methodDefinition.requestStream && !methodDefinition.responseStream) {
				implementation[methodName] = this.createUnaryHandler(methodName);
			}
		}

		return implementation;
	}

	private createUnaryHandler(methodName: string): grpc.handleUnaryCall<unknown, unknown> {
		return async (call, callback) => {
			const rawPayload = call.request;
			const metadata = extractGrpcMetadata(call.metadata);
			const wrappedRequest: GrpcOperationRequest = { payload: rawPayload, metadata };

			if (this.requestHandler) {
				try {
					const result = responseOf(await this.requestHandler(methodName, wrappedRequest));

					if (result === null) {
						callback({
							code: grpc.status.CANCELLED,
							message: "Request dropped",
						});
						return;
					}

					// Check for gRPC error status using type guard
					if (hasGrpcStatus(result)) {
						if (result.grpcStatus !== 0) {
							callback({
								code: result.grpcStatus,
								message: result.grpcMessage || "Error",
							});
							return;
						}
					}

					// Extract payload from response using type guard
					const responsePayload = hasPayload(result) ? result.payload : result;
					callback(null, responsePayload);
					return;
				} catch (error) {
					callback({
						code: grpc.status.INTERNAL,
						message: error instanceof Error ? error.message : "Unknown error",
					});
					return;
				}
			}

			callback({
				code: grpc.status.UNIMPLEMENTED,
				message: `No handler for method: ${methodName}`,
			});
		};
	}

	onRequest<TReq = unknown, TRes = unknown>(
		handler: (messageType: string, request: TReq) => Promise<RequestOutcome<TRes> | TRes | null>
	): void {
		this.requestHandler = handler as typeof this.requestHandler;
	}

	async stop(): Promise<void> {
		await shutdownServer(this.server);
	}
}

// =============================================================================
// Client Adapter
// =============================================================================

/**
 * gRPC Unary Client Adapter
 *
 * Client-side adapter for gRPC unary request/response calls.
 */
export class GrpcUnaryClientAdapter implements ISyncClientAdapter {
	private client: grpc.Client;
	private defaultTimeout?: number;

	constructor(client: grpc.Client, defaultTimeout?: number) {
		this.client = client;
		this.defaultTimeout = defaultTimeout;
	}

	/**
	 * Create gRPC unary client adapter
	 *
	 * @param host - Target host
	 * @param port - Target port
	 * @param ServiceClient - gRPC service client constructor
	 * @param tls - TLS configuration
	 * @param requestTimeout - Default request timeout in ms
	 */
	static async create(
		host: string,
		port: number,
		ServiceClient: grpc.ServiceClientConstructor,
		tls?: TlsConfig,
		requestTimeout?: number
	): Promise<GrpcUnaryClientAdapter> {
		const credentials = createClientCredentials(tls);
		const client = new ServiceClient(`${host}:${port}`, credentials);
		return new GrpcUnaryClientAdapter(client, requestTimeout);
	}

	async request<TReq = unknown, TRes = unknown>(
		messageType: string,
		data: TReq,
		limits?: RequestOptions | number
	): Promise<TRes> {
		const timeout = typeof limits === "number" ? limits : limits?.timeout;
		// Check if data is wrapped in options format
		const isOptions = hasPayload(data);
		const options = isOptions ? (data as GrpcUnaryRequestOptions) : undefined;
		const payload = isOptions ? options?.payload : data;

		const grpcMetadata = createGrpcMetadata(options?.metadata);

		// Access client methods via typed interface
		const clientMethods = this.client as unknown as GrpcClientMethods;
		const method = clientMethods[messageType];

		if (typeof method !== "function") {
			throw new Error(`Method ${messageType} not found on client`);
		}

		// Cast to unary method type
		const unaryMethod = method as GrpcUnaryClientMethod;

		// Calculate deadline from timeout
		const requestTimeout = options?.timeout ?? timeout ?? this.defaultTimeout;
		const callOptions =
			requestTimeout && requestTimeout > 0 ? { deadline: new Date(Date.now() + requestTimeout) } : undefined;

		return new Promise((resolve, reject) => {
			// Use .call() to preserve the this binding to the client
			// Always pass call options (empty object if no timeout) to avoid TypeScript overload issues
			unaryMethod.call(this.client, payload, grpcMetadata, callOptions ?? {}, (err, response) => {
				if (err) {
					const error = new Error(err.message) as Error & {
						code?: number;
						details?: string;
					};
					error.code = err.code;
					error.details = err.details;
					reject(error);
				} else {
					const wrappedResponse = { payload: response } as TRes;
					resolve(wrappedResponse);
				}
			});
		});
	}

	async close(): Promise<void> {
		this.client.close();
	}
}
