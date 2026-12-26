import { Client, expect, HttpProtocol, Server, type TestCase, TestScenario, testCase } from "testurio";

interface Api {
	work: {
		request: { method: "POST"; path: "/work"; body: { label: string; password: string; extra?: object } };
		response: { code: 200; body: { label: string } };
	};
}

const WORK = { method: "POST", path: "/work" } as const;
const ANY_PORT = { host: "127.0.0.1", port: 0 };

class Money {
	constructor(private readonly cents: number) {}
	toJSON() {
		return `${this.cents / 100} EUR`;
	}
}

/** A Map, a Set or an Error with no field of its own cannot be sent: JSON would lose it */
const SENT = { sent: true };

/** Values that JSON does not know, with a secret in each place */
const EXTRA = {
	price: new Money(1050),
	at: new Date(0),
	users: Object.assign(new Set([{ password: "s3cret" }]), SENT),
	headers: Object.assign(new Map([["authorization", "Bearer s3cret"]]), SENT),
	last: Object.assign(new Error("refused: password=s3cret"), SENT),
	bytes: Buffer.from("\u0001ann password=s3cret", "latin1"),
	run: () => 1,
};

/** A scenario that works, one that does not start, and one that does not stop */
export function make(kind: "good" | "start" | "stop"): { scenario: TestScenario; testCases: TestCase[] } {
	const server = new Server("backend", { protocol: new HttpProtocol<Api>(), listenAddress: ANY_PORT });
	const client = new Client("api", {
		protocol: new HttpProtocol<Api>(),
		targetAddress: () => server.address ?? ANY_PORT,
	});
	const stop = server.stop.bind(server);
	if (kind === "start") {
		server.start = async () => {
			throw new Error("port is busy");
		};
	}
	if (kind === "stop") {
		server.stop = async () => {
			await stop();
			throw new Error("still in use");
		};
	}

	const work = (name: string, wrong?: "check" | "error") =>
		testCase(name, (t) => {
			t.use(client).request("work", { ...WORK, body: { label: name, password: "s3cret", extra: EXTRA } });
			t.use(server)
				.onRequest("work", WORK)
				.mockResponse(({ body }) => ({ code: 200, body: { label: body.label } }));
			// Never used: a warning
			t.use(server)
				.onRequest("work", { ...WORK, matcher: () => false })
				.mockResponse(({ body }) => ({ code: 200, body }));
			t.use(client)
				.onResponse("work")
				.assert("same label", ({ body }) => {
					if (wrong === "error") throw new Error("no such field");
					expect(body).toEqual({ label: wrong === "check" ? "other" : name });
				});
			// Does not run
			if (wrong === "error") t.use(client).request("work", { ...WORK, body: { label: "late", password: "" } });
		})
			.epic("Work")
			.tags("smoke")
			.severity("critical")
			.issue("BUG-1");
	const scenario = new TestScenario({ name: `Work ${kind}`, components: [server, client] });
	return { scenario, testCases: [work("passes"), work("fails", "check"), work("breaks", "error"), work("passes")] };
}
