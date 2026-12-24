/**
 * Connections and messages that arrive while a test case registers its hooks.
 *
 * T-ASY-02 repeats async-chain and proxy-multi-client under load: tests/scripts/flaky-async.sh
 */

import { AsyncServer, scenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import {
	type AsyncTestProtocol,
	newAddress,
	newClient,
	newProtocol,
	newServer,
	PROTOCOLS,
	runAll,
} from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { pause } from "../helpers/pause";

const REGISTRATION = 50;

/** Its test cases get ready slowly, as with a broker that has to be asked first */
class SlowServer extends AsyncServer<AsyncTestProtocol> {
	/** Called when the first hook is about to be registered */
	onRegistration?: () => Promise<void>;

	async registerHook(step: Parameters<AsyncServer<AsyncTestProtocol>["registerHook"]>[0]) {
		const hook = await super.registerHook(step);
		await this.onRegistration?.();
		await new Promise((resolve) => setTimeout(resolve, REGISTRATION));
		return hook;
	}
}

describe("registration of the hooks", () => {
	it.each([...PROTOCOLS, "memory"] as const)("T-ASY-01: a connection waits for it, %s", async (name) => {
		const protocol = name === "memory" ? new MemoryProtocol({ acceptDelay: 5 }) : newProtocol(name);
		const address = await newAddress();
		const server = new SlowServer("srv", { protocol, listenAddress: address });
		const client = newClient("cli", address, { protocol });
		const handled: number[] = [];
		let isConnected = false;
		// Another program connects and sends while the first hook is being registered
		server.onRegistration = async () => {
			if (isConnected) return;
			isConnected = true;
			const connection = await protocol.createClient({ targetAddress: address });
			for (const n of [1, 2, 3]) await connection.send({ type: "ping", payload: { n } });
		};

		const result = await runAll(
			[server, client],
			testCase("is not ready yet", (test) => {
				const mock = test.use(server);
				mock.onConnection("program");
				mock.onMessage("ping", { linkId: "program" }).assert(({ n }) => {
					handled.push(n);
				});
				mock.waitMessage("ping", { matcher: ({ n }) => n === 3 }).timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.testCases[0].warnings).toEqual([]);
		expect(handled).toEqual([1, 2, 3]);
	});

	it("T-ASY-01: a server that sees a connection late does not lose its name", async () => {
		const address = await newAddress();
		const protocol = new MemoryProtocol({ acceptDelay: 30 });
		const server = newServer("srv", address, { protocol });
		const client = newClient("cli", address, { protocol, autoConnect: true });

		const result = await runAll(
			[server, client],
			testCase("sends at once", (test) => {
				test.use(server).onConnection("l");
				test.use(server).sendEvent("l", "pong", { n: 1 });
				test.use(server).broadcast("news", { n: 2 });
				test
					.use(client)
					.waitEvent("pong", { matcher: () => true })
					.timeout(1000);
				test
					.use(client)
					.waitEvent("news", { matcher: () => true })
					.timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
	});

	it("tells that an event came before the test case could take it", async () => {
		const address = await newAddress();
		const program = await newProtocol().createServer({ listenAddress: address });
		program.onConnection((connection) => {
			setTimeout(() => connection.send({ type: "news", payload: { n: 1 } }).catch(() => {}), 10);
		});
		const client = newClient("cli", address, { autoConnect: true });
		const run = scenario({ name: "greeting", components: [client] });
		run.init((test) => pause(test, 50));

		const result = await run.run(
			testCase("waits too late", (test) => {
				test.use(client).waitEvent("news").timeout(50);
			})
		);
		await program.stop();

		expect(result.testCases[0].failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(errorOf(result)).toContain('"news" arrived before the hooks of the test case were registered');
	});
});
