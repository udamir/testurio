/**
 * Wrong arguments of the steps of AsyncClient and AsyncServer are refused at the call.
 */

import { type AsyncClientStepBuilder, type AsyncServerStepBuilder, TesturioError } from "testurio";
import { TestCaseBuilder } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { type AsyncTestProtocol, newClient, newServer } from "../helpers/async-pairs";

const ADDRESS = { host: "127.0.0.1", port: 1 };

/** Call a method as JavaScript would, without the types */
function refusal(target: object, method: string, ...args: unknown[]): TesturioError {
	const call: unknown = Reflect.get(target, method);
	try {
		if (typeof call === "function") call.apply(target, args);
	} catch (error) {
		if (error instanceof TesturioError) return error;
	}
	throw new Error(`${method}() accepted ${JSON.stringify(args)}`);
}

function steps(): {
	client: AsyncClientStepBuilder<AsyncTestProtocol>;
	server: AsyncServerStepBuilder<AsyncTestProtocol>;
} {
	const test = new TestCaseBuilder(new Map());
	return { client: test.use(newClient("cli", ADDRESS)), server: test.use(newServer("srv", ADDRESS)) };
}

describe("steps of async components", () => {
	it.each<["client" | "server", string, unknown[], string, string]>([
		["client", "sendMessage", [], "messageType", "undefined"],
		["client", "sendMessage", ["  "], "messageType", '"  "'],
		["client", "waitEvent", [""], "eventType", '""'],
		["client", "onEvent", [5], "eventType", "5"],
		["client", "waitEvent", ["pong", { matcher: "x" }], "options.matcher", '"x"'],
		["client", "waitDisconnect", [{ mather: () => true }], "options.mather", "an unknown option"],
		["server", "sendEvent", [], "linkId", "undefined"],
		["server", "sendEvent", ["l"], "eventType", "undefined"],
		["server", "broadcast", [], "eventType", "undefined"],
		["server", "onMessage", [undefined], "messageType", "undefined"],
		["server", "waitMessage", [5], "messageType", "5"],
		["server", "onMessage", ["ping", { matcher: "x" }], "options.matcher", '"x"'],
		["server", "onMessage", ["ping", { mather: () => true }], "options.mather", "an unknown option"],
		["server", "onMessage", ["ping", { linkId: "" }], "options.linkId", '""'],
		["server", "onConnection", [""], "linkId", '""'],
		["server", "onDisconnect", ["l"], "handler", "undefined"],
	])("T-USE-54: %s.%s(%j) names the argument", (side, method, args, argument, received) => {
		const error = refusal(steps()[side], method, ...args);

		expect(error.code).toBe("ERR_INVALID_ARGUMENT");
		expect(error.details).toMatchObject({ method, argument });
		expect(error.message).toContain(received);
	});

	it("T-USE-55: link() needs a name", () => {
		const error = refusal(steps().server.onMessage("ping"), "link", "");

		expect(error.details).toMatchObject({ method: "link", argument: "linkId" });
	});
});
