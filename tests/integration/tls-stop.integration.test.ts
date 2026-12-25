/**
 * Servers with TLS that stop while a client is connected.
 */

import path from "node:path";
import { describe, expect, it } from "vitest";
import { runScript } from "../helpers/run-script";

const TLS_DIR = path.resolve(import.meta.dirname, "../fixtures/tls");
const FILES = ["cert.pem", "key.pem"].map((file) => path.join(TLS_DIR, file));

describe.each(["HTTP", "WebSocket", "TCP"])("the stop of a %s server with TLS", (protocol) => {
	// In a process of its own, because Node may crash
	it.each(["connected", "gone"])("does not harm the next connection, client %s", async (client) => {
		const { stdout } = await runScript("tls-stop", [protocol, client, ...FILES]);
		expect(stdout).toBe("done\n");
	});
});
