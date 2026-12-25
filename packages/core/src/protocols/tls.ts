/**
 * TLS of the protocols.
 */

import type { ServerOptions } from "node:https";
import type { TlsConfig } from "./base";

/** Codes of Node for a certificate that is not trusted */
export const NOT_TRUSTED = /SELF_SIGNED|UNABLE_TO_|^CERT_|ALTNAME_INVALID|HOSTNAME_MISMATCH/;
/** OpenSSL reads the plain text of a server as a broken TLS record */
export const NO_TLS = /wrong version number|packet length too long/;

/** With an authority, a client is asked for its certificate, but does not need one */
export function serverTls({ cert, key, ca }: TlsConfig): ServerOptions {
	return { cert, key, ca, requestCert: ca !== undefined, rejectUnauthorized: false };
}
