/**
 * Opens connections: one limit for TCP and TLS together, and errors that say what is wrong.
 */

import net from "node:net";
import tls from "node:tls";
import type { TlsConfig } from "testurio";
import { connectFailure, createError, formatAddress } from "testurio/internal";
import { TcpSocket, type TcpSocketCallbacks, type TcpSocketConfig } from "./tcp.socket";

export interface ConnectTarget {
	host: string;
	port: number;
	/** Limit for the connection with its TLS handshake (ms), 0 for none */
	timeout: number;
	/** Without it the connection is not encrypted */
	tls?: TlsConfig;
}

/** Codes of Node for a certificate that is not trusted */
const NOT_TRUSTED = /SELF_SIGNED|UNABLE_TO_|^CERT_|ALTNAME_INVALID|HOSTNAME_MISMATCH/;
/** OpenSSL reads the plain text of a server as a broken TLS record */
const NO_TLS = /wrong version number|packet length too long/;

/** @returns The connection, once messages can be sent: with TLS that is after the handshake. */
export function connectSocket(
	target: ConnectTarget,
	config: TcpSocketConfig,
	callbacks: TcpSocketCallbacks
): Promise<TcpSocket> {
	const { host, port, timeout, tls: secure } = target;
	const address = formatAddress({ host, port });
	return new Promise((resolve, reject) => {
		let phase = "connect";
		const socket = secure ? tls.connect({ host, port, ...clientTls(host, secure) }) : net.connect({ host, port });
		const settle = () => {
			clearTimeout(limit);
			socket.off("error", onError);
		};
		const onError = (error: Error) => {
			settle();
			reject(connectError(error, address, host));
		};
		const onTimeout = () => {
			settle();
			socket.on("error", () => {});
			socket.destroy();
			reject(createError("ERR_CONNECT_TIMEOUT", { address, timeout, phase }));
		};
		const limit = timeout > 0 ? setTimeout(onTimeout, timeout) : undefined;

		socket.on("error", onError);
		socket.once("connect", () => {
			phase = "tls";
		});
		socket.once(secure ? "secureConnect" : "connect", () => {
			settle();
			// At once: the first message may have come together with the end of the handshake
			resolve(new TcpSocket(socket, config, callbacks));
		});
	});
}

function clientTls(host: string, { ca, cert, key, serverName, insecureSkipVerify }: TlsConfig): tls.ConnectionOptions {
	return {
		ca,
		cert,
		key,
		// An IP address is not allowed as the name in a handshake
		servername: serverName ?? (net.isIP(host) ? undefined : host),
		rejectUnauthorized: !insecureSkipVerify,
	};
}

function connectError(cause: Error, address: string | undefined, host: string): Error {
	const code = "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
	const refusal = code && whyNotTrusted(cause, code, host);
	if (refusal) return createError("ERR_TLS_VERIFY", { address, reason: refusal, code }, { cause });
	return createError("ERR_CONNECT", { address, reason: connectFailure(cause), code }, { cause });
}

function whyNotTrusted(cause: Error, code: string, host: string): string | undefined {
	if (/^(EPROTO$|ERR_SSL_)/.test(code)) return NO_TLS.test(cause.message) ? "the peer speaks no TLS" : undefined;
	if (!NOT_TRUSTED.test(code)) return undefined;
	if (code !== "ERR_TLS_CERT_ALTNAME_INVALID" || !("cert" in cause)) return cause.message;
	const { subject, subjectaltname } = cause.cert as tls.PeerCertificate;
	return `it is for ${subjectaltname ?? subject.CN}, not for ${"host" in cause ? cause.host : host}`;
}
