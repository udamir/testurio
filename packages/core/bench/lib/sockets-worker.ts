/** Connections that a client opens for test cases in parallel, counted by a server of Node */

import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, HttpProtocol, TestScenario, testCase } from "testurio";
import { emit, HOST, workerArgs } from "./worker.ts";

const { requests, maxConnections } = workerArgs<{ requests: number; maxConnections: number }>();
let sockets = 0;
const server = createServer(async (_, response) => {
	await sleep(1);
	response.end();
}).on("connection", () => sockets++);
await once(server.listen(0, HOST), "listening");
const address = server.address();
if (typeof address !== "object" || !address) throw new Error("the server has no address");

const client = new Client("client", {
	protocol: new HttpProtocol({ maxConnections }),
	targetAddress: { host: HOST, port: address.port },
});
const cases = Array.from({ length: requests }, (_, i) =>
	testCase(`request ${i}`, (test) => {
		const api = test.use(client);
		api.request("get", { method: "GET", path: `/${i}` });
		api.onResponse("get").assert(({ code }) => code === 200);
	})
);
const result = await new TestScenario({ name: "sockets", components: [client] }).run(...cases);
emit({ sockets, failedCases: result.failedTests });
server.close();
