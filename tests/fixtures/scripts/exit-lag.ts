/**
 * Runs one scenario and prints how long the process lives on after run() has resolved.
 */

import { Client, HttpProtocol, Server, scenario, testCase } from "testurio";

interface Api {
	get: { request: { method: "GET"; path: "/x" }; response: { code: 200; body: { ok: boolean } } };
}

const GET = { method: "GET", path: "/x" } as const;
const port = Number(process.argv[2]);
const server = new Server("srv", {
	protocol: new HttpProtocol<Api>(),
	listenAddress: { host: "127.0.0.1", port },
});
const client = new Client("cli", {
	protocol: new HttpProtocol<Api>(),
	targetAddress: { host: "127.0.0.1", port },
});

const result = await scenario({ name: "exit", components: [server, client], timeout: 60_000 }).run(
	testCase("passes", (test) => {
		test.use(client).request("get", GET);
		test
			.use(server)
			.onRequest("get", GET)
			.mockResponse(() => ({ code: 200, body: { ok: true } }));
		test.use(client).onResponse("get").timeout(5000);
	})
);
const end = performance.now();
process.once("exit", () => {
	console.log(JSON.stringify({ passed: result.passed, error: result.error, lag: performance.now() - end }));
});
