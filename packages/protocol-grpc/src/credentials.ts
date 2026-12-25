/**
 * gRPC Credentials Utilities
 */

import * as grpc from "@grpc/grpc-js";
import type { TlsConfig } from "testurio";
import { checkTls } from "testurio/internal";

const pem = (text: string | undefined) => (text === undefined ? null : Buffer.from(text));

/**
 * Credentials of a server: plain text without a TLS configuration, or with `enabled: false`
 */
export function createServerCredentials(tls?: TlsConfig): grpc.ServerCredentials {
	const { ca, cert, key } = checkTls(tls, { server: true }) ?? {};
	if (!cert || !key) return grpc.ServerCredentials.createInsecure();
	return grpc.ServerCredentials.createSsl(pem(ca), [{ cert_chain: Buffer.from(cert), private_key: Buffer.from(key) }]);
}

/**
 * Credentials of a client: plain text without a TLS configuration, or with `enabled: false`
 */
export function createClientCredentials(tls?: TlsConfig): grpc.ChannelCredentials {
	const checked = checkTls(tls);
	if (!checked) return grpc.credentials.createInsecure();
	const { ca, cert, key, insecureSkipVerify } = checked;
	return grpc.credentials.createSsl(pem(ca), pem(key), pem(cert), { rejectUnauthorized: !insecureSkipVerify });
}

/** The name that the certificate of the server must have, when it is not that of the address */
export function targetNameOptions(tls?: TlsConfig): grpc.ChannelOptions {
	return tls?.serverName ? { "grpc.ssl_target_name_override": tls.serverName } : {};
}
