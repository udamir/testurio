/**
 * TLS of the protocols.
 */

import type { ServerOptions } from "node:https";
import type { Server, Socket } from "node:net";
import type { TlsConfig } from "./base";

/** Codes of Node for a certificate that is not trusted */
export const NOT_TRUSTED = /SELF_SIGNED|UNABLE_TO_|^CERT_|ALTNAME_INVALID|HOSTNAME_MISMATCH/;
/** OpenSSL reads the plain text of a server as a broken TLS record */
export const NO_TLS = /wrong version number|packet length too long/;

/** With an authority, a client is asked for its certificate, but does not need one */
export function serverTls({ cert, key, ca }: TlsConfig): ServerOptions {
	return { cert, key, ca, requestCert: ca !== undefined, rejectUnauthorized: false };
}

/**
 * The open connections of a server, also those in the TLS handshake, which `closeAllConnections()` of Node
 * does not know.
 *
 * With TLS a connection has two sockets. The one with the plain text has to be destroyed first: the other
 * order breaks the next TLS connection of the process, or lets Node crash.
 */
export class ServerSockets {
	private readonly secure = new Set<Socket>();
	private readonly raw = new Set<Socket>();

	constructor(server: Server) {
		note(server, "secureConnection", this.secure);
		note(server, "connection", this.raw);
	}

	destroy(): void {
		for (const socket of [...this.secure, ...this.raw]) socket.destroy();
	}
}

function note(server: Server, event: string, sockets: Set<Socket>): void {
	server.on(event, (socket: Socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
	});
}
