/**
 * Endings of connections, as the components of a scenario compare them. Not part of the public interface.
 */

import type { Address, DisconnectReason } from "../../protocols/base";

/**
 * The same text for one ending at both ends of a connection. The port alone stands for
 * the server: its two ends may name the host differently.
 */
export function endingKey({ port }: Address, { code, message }: DisconnectReason): string {
	return `${port} ${code} ${message}`;
}
