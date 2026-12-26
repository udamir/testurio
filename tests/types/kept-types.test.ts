/**
 * Types of the option `lifetime` and of what a reporter reads. `pnpm typecheck` is the test, the bodies only have to run.
 */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	type AsyncClientOptions,
	AsyncServer,
	Client,
	DataSource,
	type ErrorCode,
	HttpProtocol,
	type KeptAsyncClientOptions,
	type Lifetime,
	Server,
	type StepMetadata,
	type StepType,
	Subscriber,
	stopKept,
	type TestReporter,
	type TestStepResult,
	type TesturioError,
} from "testurio";
import { type Step, stampMetadata } from "testurio/internal";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { idleComponents } from "../helpers/all-components";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

interface Api {
	getUser: { request: { method: "GET"; path: "/users" }; response: { code: 200; body: { id: number } } };
}
interface Feed {
	clientMessages: { ping: { n: number } };
	serverMessages: { pong: { n: number } };
}
type Ws = WebSocketProtocol<Feed>;

const address = { host: "127.0.0.1", port: 1 };
const http = { protocol: new HttpProtocol<Api>(), listenAddress: address };
const ws = { protocol: new WebSocketProtocol<Feed>(), listenAddress: address };
const feed = { protocol: new WebSocketProtocol<Feed>(), targetAddress: address };
const context = { phase: "test", registerStep: () => {} };

describe("lifetime", () => {
	it("T-109: Server, AsyncServer, Client and DataSource take the three values and keep their types", () => {
		const lifetimes: Lifetime[] = ["scenario", "file", "run"];
		for (const lifetime of lifetimes) {
			const server = new Server("s", { ...http, lifetime });
			const socket = new AsyncServer("a", { ...ws, lifetime });
			const client = new Client("c", { protocol: http.protocol, targetAddress: address, lifetime });
			const store = new DataSource("d", { adapter: createFakeAdapter(), lifetime });
			expectTypeOf(server).toEqualTypeOf<Server<HttpProtocol<Api>>>();
			expectTypeOf(socket).toEqualTypeOf<AsyncServer<Ws>>();
			expectTypeOf(client).toEqualTypeOf<Client<HttpProtocol<Api>>>();
			for (const component of [server, socket, client, store]) {
				expectTypeOf(component.lifetime).toEqualTypeOf<Lifetime>();
				expect(component.lifetime).toBe(lifetime);
			}
		}
	});

	it("T-109: a wrong value or name is an error for each component", () => {
		// @ts-expect-error not a lifetime
		expect(() => new Server("s", { ...http, lifetime: "test" })).toThrow();
		// @ts-expect-error not a lifetime
		expect(() => new AsyncServer("a", { ...ws, lifetime: true })).toThrow();
		// @ts-expect-error not a lifetime
		expect(() => new AsyncClient("f", { ...feed, autoConnect: true, lifetime: "test" })).toThrow();
		// @ts-expect-error not a lifetime
		expect(() => new DataSource("d", { adapter: createFakeAdapter(), lifetime: "test" })).toThrow();
		// @ts-expect-error unknown option
		expect(() => new Server("s", { ...http, lifeTime: "run" })).toThrow();
		// @ts-expect-error unknown option
		expect(() => new AsyncClient("f", { ...feed, autoConnect: true, lifeTime: "run" })).toThrow();
		// @ts-expect-error unknown option
		expect(() => new Subscriber("s", { adapter: createFakeMQAdapter(), lifetime: "run" })).toThrow();
	});

	it("T-109: a kept AsyncClient needs autoConnect", () => {
		// @ts-expect-error without autoConnect
		expect(() => new AsyncClient("f", { ...feed, lifetime: "run" })).toThrow("autoConnect");
		// @ts-expect-error autoConnect is off
		expect(() => new AsyncClient("f", { ...feed, autoConnect: false, lifetime: "file" })).toThrow("autoConnect");
		// @ts-expect-error without autoConnect, with a type argument
		expect(() => new AsyncClient<Ws>("f", { ...feed, lifetime: "run" })).toThrow("autoConnect");
		// @ts-expect-error without autoConnect
		expect(() => AsyncClient.create("f", { ...feed, lifetime: "run" })).toThrow("autoConnect");
		// @ts-expect-error not a parameter of a WebSocket connection
		const wrong = () => new AsyncClient("f", { ...feed, autoConnect: { header: {} }, lifetime: "run" });
		expect(wrong).toBeTypeOf("function");

		const lifetimes: Lifetime[] = ["scenario", "file", "run"];
		const clients = [
			new AsyncClient("f", feed),
			new AsyncClient("f", { ...feed, autoConnect: false }),
			new AsyncClient("f", { ...feed, autoConnect: false, lifetime: "scenario" }),
			new AsyncClient("f", { ...feed, autoConnect: true, lifetime: "run" }),
			new AsyncClient("f", { ...feed, autoConnect: { headers: { a: "b" } }, lifetime: "file" }),
			new AsyncClient<Ws>("f", { ...feed, autoConnect: true, lifetime: "run" }),
			AsyncClient.create("f", { ...feed, autoConnect: true, lifetime: "run" }),
			...lifetimes.map((lifetime) => new AsyncClient("f", { ...feed, autoConnect: true, lifetime })),
		];
		expectTypeOf(clients).toEqualTypeOf<AsyncClient<Ws>[]>();
		const builder = clients[3].createStepBuilder(context);
		builder.onEvent("pong").assert((event) => expectTypeOf(event).toEqualTypeOf<{ n: number }>());
		// @ts-expect-error no such event
		builder.onEvent("pongg");
	});

	it("T-109: code of 0.9.1 that builds on AsyncClientOptions still compiles", () => {
		interface FeedOptions extends AsyncClientOptions<Ws> {
			channel: string;
		}
		class FeedClient extends AsyncClient<Ws> {
			constructor({ channel, ...options }: FeedOptions) {
				super(channel, options);
			}
		}
		const partial = (options: Partial<AsyncClientOptions<Ws>>) => new AsyncClient("f", { ...feed, ...options });
		const autoConnect: AsyncClientOptions["autoConnect"] = false;
		expect(new FeedClient({ ...feed, channel: "orders", autoConnect: true }).name).toBe("orders");
		expect(partial({ autoConnect }).lifetime).toBe("scenario");

		interface KeptFeedOptions extends KeptAsyncClientOptions<Ws> {
			channel: string;
		}
		const options: KeptFeedOptions = { ...feed, channel: "orders", autoConnect: true, lifetime: "run" };
		const { channel, ...rest } = options;
		expect(new AsyncClient(channel, rest).lifetime).toBe("run");
	});

	it("T-109: stopKept() returns errors with a known code", async () => {
		const errors = await stopKept();
		expectTypeOf(errors).toEqualTypeOf<TesturioError[]>();
		expect(errors.map(({ code }) => code satisfies ErrorCode)).toEqual([]);
	});
});

describe("what a reporter reads", () => {
	it("T-110: needsPayloads and the events", () => {
		const reporters: TestReporter[] = [
			{ name: "r" },
			{ name: "r", needsPayloads: true },
			// @ts-expect-error a boolean
			{ name: "r", needsPayloads: "yes" },
			// @ts-expect-error unknown field
			{ name: "r", needPayloads: true },
			// @ts-expect-error unknown event
			{ name: "r", onStepEnd: () => {} },
		];
		expect(reporters).toHaveLength(5);
	});

	it("T-110: metadata of a step has the known fields", () => {
		const read = ({ metadata }: TestStepResult) => {
			// @ts-expect-error no such field
			expect(metadata?.respnse).toBeUndefined();
			expectTypeOf(metadata?.request).toEqualTypeOf<unknown>();
			// A function of the user that takes any record
			const keys = (values: Record<string, unknown> = {}) => Object.keys(values);
			expect(keys(metadata)).toEqual(["response"]);
			return metadata?.response;
		};
		const step: TestStepResult = {
			stepNumber: 1,
			type: "onResponse",
			description: "",
			status: "passed",
			passed: true,
			duration: 0,
			startTime: 0,
			endTime: 0,
			metadata: { response: 1 },
		};
		expect(read(step)).toBe(1);
	});

	it("T-110: a component of the user can only note known fields, or those that it has declared", () => {
		const component = new Client("c", { protocol: http.protocol, targetAddress: address });
		const step: Step = { id: "1", type: "query", component, params: {}, handlers: [], mode: "action" };
		// Declared in tests/fixtures/packages/smoke.ts
		const own: StepMetadata = { smokeQuery: "select 1" };
		stampMetadata(step, own);
		// @ts-expect-error no such field
		stampMetadata(step, { respnse: 1 });
		// @ts-expect-error a text
		stampMetadata(step, { smokeQuery: 1 });
		expect(step.metadata).toEqual({ smokeQuery: 1, respnse: 1 });
	});

	it("T-110: types of steps and codes are known names, and others are possible", () => {
		const known: Array<TestStepResult["type"]> = ["onResponse" satisfies StepType, "stepOfMyComponent"];
		// @ts-expect-error not a step of testurio
		const wrong: StepType = "stepOfMyComponent";
		// @ts-expect-error not a text
		const number: TestStepResult["type"] = 1;
		expect([...known, wrong, number]).toHaveLength(4);

		const texts: string[] = known;
		expect(texts).toHaveLength(2);
		const reporter: TestReporter = {
			name: "r",
			onTestCaseComplete({ failure }) {
				if (failure?.code === ("ERR_WAIT_TIMEOUT" satisfies ErrorCode)) return;
			},
		};
		expect(reporter.name).toBe("r");
	});

	it("T-110: StepType names all methods of the builders that declare a step", () => {
		// Without the names that are only for other code of testurio
		type Builder = ReturnType<
			ReturnType<typeof idleComponents>[keyof ReturnType<typeof idleComponents>]["createStepBuilder"]
		>;
		type MethodsOf<T> = T extends unknown
			? Exclude<keyof T, "name" | "requests" | "responseStep" | "waitMessageFrom">
			: never;
		expectTypeOf<MethodsOf<Builder>>().toEqualTypeOf<StepType>();
	});
});
