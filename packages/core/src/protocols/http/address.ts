/**
 * Addresses in messages and in the Host header.
 */

import { isIPv6 } from "node:net";

/** `localhost:80`, `[::1]:80`; without a port only the host */
export function addressText({ host, port }: { host: string; port?: number }): string {
	const name = isIPv6(host) ? `[${host}]` : host;
	return port === undefined ? name : `${name}:${port}`;
}
