/**
 * Types of the public interface. `pnpm typecheck` is the test, the bodies only have to run.
 */

import type { TlsConfig } from "testurio";
import { expect as texpect } from "testurio";
import { describe, expect, it } from "vitest";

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
