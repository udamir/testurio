/**
 * Stop of a gRPC server.
 */

import type { Server } from "@grpc/grpc-js";

/** Time for clients to close their connections (ms) */
const SHUTDOWN_GRACE = 500;

/** A client that keeps its connection open would block the server for ever */
export async function shutdownServer(server: Server): Promise<void> {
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
