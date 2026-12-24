/**
 * Start and stop of a gRPC server.
 */

import * as grpc from "@grpc/grpc-js";
import type { Address, ServerProtocolConfig } from "testurio";
import { createError, formatAddress } from "testurio/internal";
import { createServerCredentials } from "./credentials";

/** Time for clients to close their connections (ms) */
const SHUTDOWN_GRACE = 500;

export interface GrpcServerOptions {
	services: Iterable<grpc.ServiceDefinition>;
	channelOptions?: grpc.ChannelOptions;
	/** Handler of a method. The server answers UNIMPLEMENTED for a method without one. */
	handlerOf: (name: string, method: grpc.MethodDefinition<unknown, unknown>) => grpc.UntypedHandleCall | undefined;
}

export interface RunningServer {
	server: grpc.Server;
	/** With the port that the server got for port 0 */
	address: Address;
}

export async function startServer(
	{ listenAddress, tls }: ServerProtocolConfig,
	{ services, channelOptions, handlerOf }: GrpcServerOptions
): Promise<RunningServer> {
	const server = new grpc.Server(channelOptions);
	for (const service of services) {
		const handlers: grpc.UntypedServiceImplementation = {};
		for (const [name, method] of Object.entries(service)) {
			const handler = handlerOf(name, method);
			if (handler) handlers[name] = handler;
		}
		server.addService(service, handlers);
	}

	const credentials = createServerCredentials(tls);
	const { host } = listenAddress;
	const text = formatAddress(listenAddress) ?? "";
	return new Promise((resolve, reject) => {
		server.bindAsync(text, credentials, (cause, port) => {
			if (!cause) {
				resolve({ server, address: { host, port } });
				return;
			}
			server.forceShutdown();
			const reason = cause.message.replace(/\s*\n\s*/g, " ");
			const isInUse = reason.includes("EADDRINUSE");
			const hint = isInUse ? "stop the program that uses the port, or listen on port 0 to get a free one." : undefined;
			reject(createError("ERR_COMPONENT_START", { address: text, reason, hint }, { cause }));
		});
	});
}

/** A client that keeps its connection open would block the server for ever */
export async function shutdownServer(server: grpc.Server): Promise<void> {
	await new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			server.forceShutdown();
			resolve();
		}, SHUTDOWN_GRACE);
		server.tryShutdown(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}
