/**
 * T-33: which host the system behind an HTTP proxy sees.
 */

import type * as http from "node:http";
import * as https from "node:https";
import { Client, HttpProtocol, type HttpProtocolOptions, Server, TestScenario, testCase } from "testurio";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { CERT, call, HOST, KEY, listen, startBackend } from "../helpers/http-peers";

type Shop = {
	send: {
		request: { method: "POST"; path: "/send"; headers?: Record<string, string> };
		response: { code: 200 | 403; body: string };
	};
	leave: { request: { method: "GET"; path: "/leave" }; response: { code: 302; body: string } };
};

/** As frameworks do it against forged requests, and with absolute addresses */
const answer = (req: http.IncomingMessage, res: http.ServerResponse) => {
	const { host, origin } = req.headers;
	if (req.url === "/leave") return res.writeHead(302, { location: `http://${host}/thanks` }).end();
	const isSame = origin === `http://${host}`;
	return res.writeHead(isSame ? 200 : 403, { "content-type": "text/plain" }).end(isSame ? "ok" : "forged");
};

async function startProxy(options: HttpProtocolOptions<Shop>, target: { port: number; isSecure?: boolean }) {
	const { port, isSecure } = target;
	const proxy = new Server("proxy", {
		protocol: new HttpProtocol<Shop>(options),
		listenAddress: { host: HOST, port: 0 },
		targetAddress: { host: isSecure ? "localhost" : HOST, port },
		...(isSecure && { targetTls: { enabled: true, ca: CERT } }),
	});
	await proxy.start();
	onTestFinished(() => proxy.stop());
	return proxy.address.port;
}

const send = (port: number) =>
	call({ port, method: "POST", path: "/send", headers: { origin: `http://${HOST}:${port}` }, body: "x" });

describe("T-33: Host and Origin behind a proxy", () => {
	it.each<HttpProtocolOptions<Shop>>([
		{},
		{ keepHost: false },
	])("with %o the system sees its own address", async (options) => {
		const backend = await startBackend(answer);
		const port = await startProxy(options, backend);
		expect((await send(port)).status).toBe(403);
		expect(backend.seen[0].headers.host).toBe(`${HOST}:${backend.port}`);
		expect(backend.seen[0].rawHeaders.filter((name) => name.toLowerCase() === "host")).toHaveLength(1);
		const { headers } = await call({ port, path: "/leave" });
		expect(headers.location).toBe(`http://${HOST}:${backend.port}/thanks`);
	});

	it("with keepHost it sees the address of the caller, and a redirect stays in the proxy", async () => {
		const backend = await startBackend(answer);
		const port = await startProxy({ keepHost: true }, backend);
		expect((await send(port)).status).toBe(200);
		expect(backend.seen[0].headers.host).toBe(`${HOST}:${port}`);
		expect(backend.seen[0].rawHeaders.filter((name) => name.toLowerCase() === "host")).toHaveLength(1);
		const { headers } = await call({ port, path: "/leave" });
		expect(headers.location).toBe(`http://${HOST}:${port}/thanks`);
	});

	it("a hook changes both, with and without the option", async () => {
		for (const keepHost of [false, true]) {
			const backend = await startBackend(answer);
			const proxy = new Server("proxy", {
				protocol: new HttpProtocol<Shop>({ keepHost }),
				listenAddress: { host: HOST, port: 0 },
				targetAddress: { host: HOST, port: backend.port },
			});
			const client = new Client("client", {
				protocol: new HttpProtocol<Shop>(),
				targetAddress: () => proxy.address,
			});
			const result = await new TestScenario({ name: "s", components: [proxy, client] }).run(
				testCase("one", (t) => {
					t.use(client).request("send", { method: "POST", path: "/send", headers: { origin: "http://page.test" } });
					t.use(proxy)
						.onRequest("send", { method: "POST", path: "/send" })
						.proxy((request) => ({
							...request,
							headers: { ...request.headers, host: "a.test", origin: "http://a.test" },
						}));
					t.use(client)
						.onResponse("send")
						.assert("accepted", ({ code }) => code === 200);
				})
			);
			expect(result.testCases[0].error).toBeUndefined();
			expect(backend.seen[0].headers).toMatchObject({ host: "a.test", origin: "http://a.test" });
		}
	});

	it("over TLS the certificate of the system counts, not that of the kept host", async () => {
		const seen: unknown[] = [];
		const server = https.createServer({ cert: CERT, key: KEY }, (req, res) => {
			seen.push(req.headers.host);
			res.end("ok");
		});
		const port = await startProxy({ keepHost: true }, { port: await listen(server), isSecure: true });
		// The certificate is only for "localhost"
		expect((await call({ port, path: "/", headers: { host: "shop.test" } })).status).toBe(200);
		expect(seen).toEqual(["shop.test"]);
	});

	it.each([false, true])("a WebSocket gets the same host (keepHost: %s)", async (keepHost) => {
		const backend = await startBackend();
		const hosts: unknown[] = [];
		new WebSocketServer({ server: backend.server }).on("connection", (_, request) => hosts.push(request.headers.host));
		const port = await startProxy({ keepHost }, backend);
		const socket = new WebSocket(`ws://${HOST}:${port}/`);
		onTestFinished(() => socket.terminate());
		await new Promise((resolve, reject) => socket.on("open", resolve).on("error", reject));
		expect(hosts).toEqual([`${HOST}:${keepHost ? port : backend.port}`]);
	});

	it("a wrong value is refused", () => {
		expect(() => Reflect.construct(HttpProtocol, [{ keepHost: "yes" }])).toThrow(/"keepHost"/);
		// @ts-expect-error - only true or false
		expect(() => new HttpProtocol({ keepHost: 1 })).toThrow(/"keepHost"/);
	});
});
