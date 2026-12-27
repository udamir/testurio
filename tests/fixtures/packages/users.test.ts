/**
 * Runs with the Vitest of a project that has the packed packages installed.
 */

import { scenarioTest, scenarioTests } from "@testurio/vitest";
import { type Address, Client, HttpProtocol, Server, scenario, testCase } from "testurio";
import { describe } from "vitest";

interface UserApi {
	getUser: {
		request: { method: "GET"; path: "/users/{id}" };
		response: { code: 200; body: { id: string } };
	};
}

const LISTEN: Address = { host: "127.0.0.1", port: 0 };

const mock = new Server("mock", { protocol: new HttpProtocol<UserApi>(), listenAddress: LISTEN, lifetime: "run" });
const api = new Client("api", {
	protocol: new HttpProtocol<UserApi>(),
	targetAddress: () => mock.address ?? LISTEN,
});

describe("Users", () => {
	const test = scenarioTest({ components: [mock, api] });

	test("Get user", (t) => {
		t.use(api).request("getUser", { method: "GET", path: "/users/1" });
		t.use(mock)
			.onRequest("getUser", { method: "GET", path: "/users/{id}" })
			.mockResponse(({ params }) => ({ code: 200, body: { id: params.id } }));
		t.use(api)
			.onResponse("getUser")
			.assert("has the id", ({ body }) => body.id === "1");
	});

	test("Fails", (t) => {
		t.use(api).request("getUser", { method: "GET", path: "/users/2" });
		t.use(mock)
			.onRequest("getUser", { method: "GET", path: "/users/{id}" })
			.mockResponse(() => ({ code: 200, body: { id: "3" } }));
		t.use(api)
			.onResponse("getUser")
			.assert("has the id", ({ body }) => body.id === "2"); // the failure
	});
});

describe("Existing", () => {
	scenarioTests(scenario({ name: "Existing" }), [testCase("Empty", () => {})]);
});
