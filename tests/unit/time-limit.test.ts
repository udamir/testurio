/**
 * Time limits with and without a debugger.
 */

import { expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { runScript } from "../helpers/run-script";

const STOP = 'DataSource "db" did not stop cleanly: no answer within 50 ms.';
/** For the libraries of gRPC */
const fromPackage = "protocol-grpc";

it("T-09: time limits work without a debugger", async () => {
	const { stdout, stderr } = await runScript("time-limits", [String(await getFreePort())], { fromPackage });
	expect(JSON.parse(stdout)).toEqual({
		patience: 1000,
		none: 0,
		withLimit: "late",
		scenario: "ERR_TEST_TIMEOUT",
		step: "ERR_STEP_TIMEOUT",
		polling: "ERR_RETRY_TIMEOUT",
		request: "ERR_REQUEST_TIMEOUT",
		waiting: "ERR_WAIT_TIMEOUT",
		stop: STOP,
		lateConnection: "ERR_LINK_UNKNOWN",
		webSocket: "ERR_CONNECT_TIMEOUT",
		tcp: "ERR_CONNECT_TIMEOUT",
		grpcStream: "ERR_CONNECT_TIMEOUT",
		grpcUnary: "ERR_REQUEST_TIMEOUT",
	});
	expect(stderr).toBe("");
});

it("T-09: a debugger lifts them, but not the limit for the stop of a component, and one line says so", async () => {
	const nodeArgs = ["--inspect=127.0.0.1:0"];
	const { stdout, stderr } = await runScript("time-limits", [String(await getFreePort())], { nodeArgs, fromPackage });
	expect(JSON.parse(stdout)).toEqual({
		patience: "no limit",
		none: 0,
		withLimit: "passed",
		scenario: "passed",
		step: "passed",
		polling: "passed",
		request: "passed",
		waiting: "passed",
		stop: STOP,
		lateConnection: "passed",
		webSocket: "no limit",
		tcp: "no limit",
		grpcStream: "no limit",
		grpcUnary: "no limit",
	});
	expect(stderr.split("\n").filter((line) => line.includes("time limits"))).toEqual([
		"A debugger is attached: time limits are off.",
	]);
});
