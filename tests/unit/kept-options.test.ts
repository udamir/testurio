/**
 * The option `lifetime`.
 */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	Client,
	DataSource,
	HttpProtocol,
	Publisher,
	Server,
	Subscriber,
	scenario,
	stopKept,
	testCase,
} from "testurio";
import { isKept } from "testurio/internal";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

const address = { host: "127.0.0.1", port: 0 };
const [http, ws] = [new HttpProtocol(), new WebSocketProtocol()];

/** Every component with this lifetime; not typed, as in JavaScript */
const create = (lifetime: unknown, options: object = {}) => {
	const make = (type: new (...args: never[]) => unknown, own: object) => () =>
		Reflect.construct(type, ["it", { ...own, ...options, ...(lifetime !== undefined && { lifetime }) }]);
	return {
		Server: make(Server, { protocol: http, listenAddress: address }),
		Client: make(Client, { protocol: http, targetAddress: address }),
		AsyncServer: make(AsyncServer, { protocol: ws, listenAddress: address }),
		AsyncClient: make(AsyncClient, { protocol: ws, targetAddress: address, autoConnect: true }),
		DataSource: make(DataSource, { adapter: createFakeAdapter() }),
		Publisher: make(Publisher, { adapter: createFakeMQAdapter() }),
		Subscriber: make(Subscriber, { adapter: createFakeMQAdapter() }),
	};
};
const OFFERED = ["Server", "Client", "AsyncServer", "AsyncClient", "DataSource"] as const;

afterEach(async () => {
	expect(await stopKept()).toEqual([]);
});

describe("lifetime", () => {
	it.each(OFFERED)('T-93: %s has it, "scenario" by default', (type) => {
		expect(create(undefined)[type]()).toMatchObject({ lifetime: "scenario" });
		for (const lifetime of ["scenario", "file", "run"]) expect(create(lifetime)[type]()).toMatchObject({ lifetime });
	});

	it.each(OFFERED)("T-93: %s refuses another value", (type) => {
		for (const wrong of ["test", true, null]) {
			expect(create(wrong)[type]).toThrow(
				`Invalid option "lifetime" for ${type} "it": expected one of "scenario", "file", "run"`
			);
		}
	});

	it.each(["Publisher", "Subscriber"] as const)("T-93: %s does not know it", (type) => {
		expect(create("run")[type]).toThrow(/Invalid option "lifetime".* received "an unknown option"/);
	});

	it.each(["file", "run"])("T-93: an AsyncClient with %s needs autoConnect", (lifetime) => {
		for (const autoConnect of [undefined, false]) {
			expect(create(lifetime, { autoConnect }).AsyncClient).toThrow(
				/Invalid option "autoConnect" for AsyncClient "it": .*\n {2}Fix: add autoConnect, a connection of connect\(\) ends with its test case\./
			);
		}
		expect(create(lifetime, { autoConnect: { headers: {} } }).AsyncClient).not.toThrow();
		expect(create("scenario", { autoConnect: false }).AsyncClient).not.toThrow();
	});

	it("T-93: isKept() knows a component without the field", () => {
		expect(isKept(new Publisher("pub", { adapter: createFakeMQAdapter() }))).toBe(false);
		expect(isKept(new DataSource("db", { adapter: createFakeAdapter(), lifetime: "file" }))).toBe(true);
	});

	it("T-93: two DataSources with one adapter need the same, also in different scenarios", async () => {
		const adapter = createFakeAdapter();
		const [first, second] = [new DataSource("a", { adapter, lifetime: "run" }), new DataSource("b", { adapter })];
		const third = new DataSource("c", { adapter, lifetime: "run" });
		const run = (...components: DataSource<typeof adapter>[]) =>
			scenario({ name: "S", components }).run(testCase("empty", () => {}));

		const together = await run(first, second);
		expect(together.testCases[0].failure?.code).toBe("ERR_INVALID_OPTION");
		expect(together.error).toContain(
			'Invalid option "lifetime" for DataSource "b": expected "run", as DataSource "a" with the same adapter has it, received "scenario".'
		);
		expect(together.error).toContain("Fix: use the same lifetime for both.");
		expect(first.getState()).toBe("created");

		expect((await run(first, third)).passed).toBe(true);
		expect((await run(second)).testCases[0].failure?.code).toBe("ERR_INVALID_OPTION");
		expect(adapter.isConnected()).toBe(true);
	});
});
