/**
 * Two scenarios with a kept server, without a test runner. Prints what came out when the process ends.
 */

import { Client, HttpProtocol, Server, scenario, stopKept, testCase } from "testurio";

interface Api {
	get: { request: { method: "GET"; path: "/x" }; response: { code: 200; body: { n: number } } };
}

const server = new Server("srv", {
	protocol: new HttpProtocol<Api>(),
	listenAddress: { host: "127.0.0.1", port: 0 },
	lifetime: "run",
});
const client = new Client("api", { protocol: new HttpProtocol<Api>(), targetAddress: () => server.address });

async function run(n: number): Promise<{ passed: boolean; port: number }> {
	const getX = testCase("get x", (test) => {
		test
			.use(server)
			.onRequest("get", { method: "GET", path: "/x" })
			.mockResponse(() => ({ code: 200, body: { n } }));
		test.use(client).request("get", { method: "GET", path: "/x" });
		test
			.use(client)
			.onResponse("get")
			.assert(({ body }) => body.n === n);
	});
	const { passed } = await scenario({ name: `scenario ${n}`, components: [server, client] }).run(getX);
	return { passed, port: server.address.port };
}

async function main(): Promise<void> {
	const runs = [await run(1), await run(2)];
	const errors = await stopKept();
	const end = performance.now();
	process.once("exit", () => {
		console.log(JSON.stringify({ runs, errors: errors.length, lag: performance.now() - end }));
	});
}

void main();
