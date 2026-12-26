/** Secrets at each place that a report shows */

import { scenarioTest } from "@testurio/vitest";
import { Client, expect, HttpProtocol, Server } from "testurio";
import { describe } from "vitest";
import { during } from "./during";

interface Api {
	login: {
		request: { method: "POST"; path: "/login"; headers: { authorization: string }; body: { password: string } };
		response: { code: 200; body: { user: string; token: string } };
	};
}

const LOGIN = { method: "POST", path: "/login" } as const;
const [given, wanted] = ["s3cret-one", "s3cret-two"];

describe("Login", () => {
	const server = new Server("backend", {
		protocol: new HttpProtocol<Api>(),
		listenAddress: { host: "127.0.0.1", port: 0 },
	});
	const client = new Client("api", {
		protocol: new HttpProtocol<Api>(),
		targetAddress: () => server.address ?? { host: "127.0.0.1", port: 1 },
	});
	const test = scenarioTest({ components: [server, client] });
	const logIn =
		(check: (body: { user: string; token: string }) => void) => (t: Parameters<Parameters<typeof test>[1]>[0]) => {
			const headers = { authorization: `Bearer ${given}` };
			t.use(client).request("login", { ...LOGIN, headers, body: { password: given } });
			t.use(server)
				.onRequest("login", LOGIN)
				.mockResponse(async () => {
					await during?.();
					return { code: 200, body: { user: "ann", token: given } };
				});
			t.use(client)
				.onResponse("login")
				.assert("is right", ({ body }) => check(body));
		};

	test(
		"Only the secret differs",
		logIn((body) => expect(body).toEqual({ user: "ann", token: wanted }))
	);
	test(
		"In bytes",
		logIn(() => {
			const [actual, expected] = [given, wanted].map((secret) => ({ data: Buffer.from(`token=${secret}`) }));
			expect(actual).toEqual(expected);
		})
	);
	test(
		"Passes",
		logIn(({ user }) => expect(user).toBe("ann"))
	);
	test(
		"In a text",
		logIn(() => {
			throw new Error(`refused: password=${given}`);
		})
	);
});
