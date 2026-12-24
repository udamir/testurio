/**
 * Types of exec() and retry() of a data source. `pnpm typecheck` is the test, the bodies only have to run.
 */

import { DataSource } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

interface Row {
	id: number;
}

const context = { phase: "test", registerStep: () => {} };
const db = () => new DataSource("db", { adapter: createFakeAdapter() }).createStepBuilder(context);
const findRow = async (): Promise<Row | null> => ({ id: 1 });

describe("retry()", () => {
	it("T-DS-03: a type guard takes its type out of the result", () => {
		expect(() => {
			db()
				.exec(findRow)
				.retry((row): row is null => row === null)
				.assert((row) => row.id)
				.timeout(100)
				.assert("has an id", (row) => {
					expectTypeOf(row).toEqualTypeOf<Row>();
				});
			db()
				.exec("find", findRow)
				.retry((row): row is null => row === null, { timeout: 100, interval: 10 })
				.assert((row) => row.id);
			db()
				.exec("find", findRow)
				.retry((row): row is null => row === null, 100)
				.assert((row) => row.id);
		}).not.toThrow();
	});

	it("T-DS-03: a predicate that is no type guard keeps the type", () => {
		db()
			.exec(findRow)
			.retry((row) => row?.id === 0)
			.assert((row) => {
				expectTypeOf(row).toEqualTypeOf<Row | null>();
				// @ts-expect-error row may be null
				return () => row.id;
			});
		expect(true).toBe(true);
	});
});

describe("exec()", () => {
	it("T-DS-02: takes callbacks with one parameter and with the signal", () => {
		expect(() => {
			db().exec(async () => 1);
			db().exec(async (client) => client.get("key"));
			db().exec("with a signal", async (client, { signal }) => {
				expectTypeOf(signal).toEqualTypeOf<AbortSignal>();
				return client.get("key");
			});
		}).not.toThrow();
	});
});
