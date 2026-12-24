/**
 * Parallel Execution Isolation Integration Tests — task 046
 *
 * Verifies that when multiple test cases run in parallel against the SAME shared
 * `Client` + `Server`, each test case's request-driven response hooks
 * (`onResponse`) resolve only against its own response — not another test case's.
 *
 * Port range: 37xxx (first new test to use this range).
 */

import { Client, HttpProtocol, type HttpResponse, Server, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";

// ============================================================================
// HTTP Service Definition
// ============================================================================

interface EchoBody {
	marker: string;
}

interface ServiceOperations {
	echo: {
		request: { method: "POST"; path: "/echo"; body: EchoBody };
		response: { code: 200; body: EchoBody };
	};
}

// Port counter for this test file (37xxx range — first new test to use this range)
let portCounter = 37000;
function getNextPort(): number {
	return portCounter++;
}

const createMockServer = (name: string, port: number) =>
	new Server(name, {
		protocol: new HttpProtocol<ServiceOperations>(),
		listenAddress: { host: "localhost", port },
	});

const createClient = (name: string, port: number) =>
	new Client(name, {
		protocol: new HttpProtocol<ServiceOperations>(),
		targetAddress: { host: "localhost", port },
	});

describe("Parallel Execution Isolation", () => {
	it("resolves each parallel test case's onResponse only against its own response", async () => {
		const port = getNextPort();
		const server = createMockServer("mock", port);
		const client = createClient("api", port);

		const scenario = new TestScenario({
			name: "Parallel onResponse isolation",
			components: [server, client],
		});

		// Per-test-case observation of what each onResponse saw and how often it fired.
		const seen: Record<string, string[]> = { A: [], B: [] };

		const makeTc = (tag: string) =>
			testCase(`echo ${tag}`, (test) => {
				const api = test.use(client);
				const mock = test.use(server);

				api.request("echo", { method: "POST", path: "/echo", body: { marker: tag } });

				// Identical shared-mock behavior: echo the request marker back.
				mock.onRequest("echo", { method: "POST", path: "/echo" }).mockResponse((req) => ({
					code: 200,
					body: { marker: req.body.marker },
				}));

				api.onResponse("echo").assert((res: HttpResponse<EchoBody>) => {
					seen[tag].push(res.body.marker);
					return res.body.marker === tag;
				});
			});

		// Each argument is its own concurrent group → A and B run in parallel.
		const result = await scenario.run(makeTc("A"), makeTc("B"));

		expect(result.passed, result.error).toBe(true);
		// Each onResponse fired exactly once, against its own marker.
		expect(seen.A).toEqual(["A"]);
		expect(seen.B).toEqual(["B"]);
	});

	it("keeps sequential execution correct (no regression)", async () => {
		const port = getNextPort();
		const server = createMockServer("mock", port);
		const client = createClient("api", port);

		const scenario = new TestScenario({
			name: "Sequential onResponse",
			components: [server, client],
		});

		const seen: Record<string, string[]> = { A: [], B: [] };

		const makeTc = (tag: string) =>
			testCase(`echo ${tag}`, (test) => {
				const api = test.use(client);
				const mock = test.use(server);

				api.request("echo", { method: "POST", path: "/echo", body: { marker: tag } });
				mock.onRequest("echo", { method: "POST", path: "/echo" }).mockResponse((req) => ({
					code: 200,
					body: { marker: req.body.marker },
				}));
				api.onResponse("echo").assert((res: HttpResponse<EchoBody>) => {
					seen[tag].push(res.body.marker);
					return res.body.marker === tag;
				});
			});

		// Single-array argument → sequential group.
		const result = await scenario.run([makeTc("A"), makeTc("B")]);

		expect(result.passed, result.error).toBe(true);
		expect(seen.A).toEqual(["A"]);
		expect(seen.B).toEqual(["B"]);
	});

	it("keeps a persistent (init) mock visible to every parallel test case", async () => {
		const port = getNextPort();
		const server = createMockServer("mock", port);
		const client = createClient("api", port);

		const scenario = new TestScenario({
			name: "Persistent mock cross-match",
			components: [server, client],
		});

		// Persistent mock registered in init: echoes the request marker for ALL test cases.
		scenario.init((test) => {
			test
				.use(server)
				.onRequest("echo", { method: "POST", path: "/echo" })
				.mockResponse((req) => ({ code: 200, body: { marker: req.body.marker } }));
		});

		const seen: Record<string, string[]> = { A: [], B: [] };

		const makeTc = (tag: string) =>
			testCase(`echo ${tag}`, (test) => {
				const api = test.use(client);
				api.request("echo", { method: "POST", path: "/echo", body: { marker: tag } });
				api.onResponse("echo").assert((res: HttpResponse<EchoBody>) => {
					seen[tag].push(res.body.marker);
					return res.body.marker === tag;
				});
			});

		const result = await scenario.run(makeTc("A"), makeTc("B"));

		expect(result.passed, result.error).toBe(true);
		expect(seen.A).toEqual(["A"]);
		expect(seen.B).toEqual(["B"]);
	});
});
