/**
 * Types of the public interface. `pnpm typecheck` is the test, the bodies only have to run.
 */

import type { TlsConfig } from "testurio";
import { expect as texpect } from "testurio";
import { describe, expect, it } from "vitest";
import { idleComponents } from "../helpers/all-components";

describe("expect()", () => {
	it("T-TYP-02: .not has every matcher of the type", () => {
		expect(() => {
			texpect(2).not.toBeGreaterThan(3);
			texpect("s").not.toMatch(/x/);
			texpect([1]).not.toContain(2);
			texpect({ a: 1 }).not.toHaveProperty("b");
		}).not.toThrow();
	});
});

describe("assert()", () => {
	it("T-TYP-01: takes predicates that return nothing, a promise or any value on all six builders", () => {
		const { client, server, asyncClient, asyncServer, subscriber, dataSource } = idleComponents();
		const context = { phase: "test", registerStep: () => {} };
		const request = { method: "GET", path: "/item" } as const;

		const requests = client.createStepBuilder(context);
		requests.request("getItem", request);
		requests
			.onResponse("getItem")
			.assert((r) => {
				texpect(r.body.n).toBeDefined();
			})
			.assert("d", async (r) => {
				texpect(r.code).toBe(200);
			})
			.assert((r) => `${r.body.n}`);
		server
			.createStepBuilder(context)
			.onRequest("getItem", request)
			.assert((r) => {
				texpect(r).toBeDefined();
			})
			.assert("d", async (r) => {
				texpect(r).toBeDefined();
			})
			.assert((r) => r.path);
		asyncClient
			.createStepBuilder(context)
			.onEvent("pong")
			.assert((r) => {
				texpect(r.n).toBeDefined();
			})
			.assert("d", async (r) => {
				texpect(r.n).toBeDefined();
			})
			.assert((r) => `${r.n}`);
		asyncServer
			.createStepBuilder(context)
			.onMessage("ping")
			.assert((r) => {
				texpect(r.n).toBeDefined();
			})
			.assert("d", async (r) => {
				texpect(r.n).toBeDefined();
			})
			.assert((r) => `${r.n}`);
		subscriber
			.createStepBuilder(context)
			.onMessage("orders")
			.assert((r) => {
				texpect(r).toBeDefined();
			})
			.assert("d", async (r) => {
				texpect(r).toBeDefined();
			})
			.assert((r) => String(r));
		const hook = dataSource
			.createStepBuilder(context)
			.exec(async () => ({ n: 1 }))
			.assert((r) => {
				texpect(r.n).toBeDefined();
			})
			.assert("d", async (r) => {
				texpect(r.n).toBeDefined();
			})
			.assert((r) => `${r.n}`);

		expect(hook).toBeDefined();
	});
});

describe("TlsConfig", () => {
	it("T-TYP-10: takes PEM text only", () => {
		const configs: TlsConfig[] = [
			{ cert: "-----BEGIN CERTIFICATE-----", insecureSkipVerify: true },
			// @ts-expect-error a certificate is PEM text
			{ enabled: true, cert: Buffer.from("x") },
			// @ts-expect-error unknown option
			{ enabled: true, rejectUnauthorized: false },
			// @ts-expect-error there is no option for a path
			{ enabled: true, certPath: "./server.crt" },
		];
		expect(configs).toHaveLength(4);
	});
});
