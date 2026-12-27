import { once } from "node:events";
import { createServer } from "node:net";
import { scenarioTest } from "@testurio/vitest";
import { HttpProtocol, Server, type TestCaseBuilder } from "testurio";
import { afterAll, describe } from "vitest";
import { record, service } from "./lib";

const other = createServer();
await once(other.listen(0, "127.0.0.1"), "listening");
const address = other.address();
const port = typeof address === "object" && address ? address.port : 0;
afterAll(() => other.close());

describe("Port in use", () => {
	const good = service("good");
	const blocked = new Server("blocked", {
		protocol: new HttpProtocol(),
		listenAddress: { host: "127.0.0.1", port },
	});
	const test = scenarioTest({ components: [...good.components, blocked], stop: () => record("cleanup") });

	test("First", good.work("first"));
	test("Second", good.work("second"));
	test.describe("Flow", { stopOnFailure: true }, () => {
		test("Third", good.work("third"));
		test("Fourth", good.work("fourth"));
	});
});

function brokenInit(test: TestCaseBuilder): void {
	record("init");
	throw new Error(`no data for ${typeof test.use}`);
}

describe('Names with "quotes" & (brackets) > $1', () => {
	const users = service("users");
	const test = scenarioTest({ components: users.components, init: brokenInit });
	test("Get user", users.work("get user"));
});

describe("With a name", () => {
	const users = service("named");
	const test = scenarioTest({ name: "Own name", components: users.components, init: brokenInit });
	test("Get user", users.work("get user"));
});

describe("Healthy", () => {
	const users = service("healthy");
	const test = scenarioTest({ components: users.components });
	test("Get user", users.work("healthy"));
});
