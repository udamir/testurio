/**
 * Runs one scenario with a database one or more times, and prints what came out and how long the
 * process lives on after that.
 */

import { inspect } from "node:util";
import { ClickHouseAdapter, type ClickHouseAdapterConfig } from "@testurio/adapter-clickhouse";
import { MongoAdapter, type MongoAdapterConfig } from "@testurio/adapter-mongo";
import { PostgresAdapter, type PostgresAdapterConfig } from "@testurio/adapter-pg";
import { DataSource, type DataSourceHookBuilder, scenario, type TestCaseBuilder, testCase } from "testurio";
import type { Component } from "testurio/internal";

export type DataSourceRunInput = {
	runs?: number;
	/** Called after the first query of a run. The next one gets 200 ms. */
	freezeUrl?: string;
	/** MongoDB: queries at the same time after that. All but one of them open a connection. */
	queries?: number;
} & (
	| { type: "postgres"; config: PostgresAdapterConfig }
	| { type: "mongodb"; config: MongoAdapterConfig }
	| { type: "clickhouse"; config: ClickHouseAdapterConfig }
);

export interface DataSourceRunOutput {
	passed: boolean[];
	/** Of the first run */
	error?: string;
	code?: string;
	/** Codes of the error and of its causes */
	causes: unknown[];
	/** Everything that a runner could print of the error */
	inspected: string;
	/** Of all runs (ms) */
	elapsed: number;
	/** From the end of the last run to the end of the process (ms) */
	lag: number;
}

const input: DataSourceRunInput = JSON.parse(process.argv[2]);
const { freezeUrl } = input;

function createDatabase(): {
	component: Component;
	ping: (test: TestCaseBuilder, queries?: number) => DataSourceHookBuilder;
} {
	switch (input.type) {
		case "postgres": {
			const component = new DataSource("db", { adapter: new PostgresAdapter(input.config) });
			return { component, ping: (test) => test.use(component).exec("ping", (pool) => pool.query("SELECT 1")) };
		}
		case "mongodb": {
			const component = new DataSource("db", { adapter: new MongoAdapter(input.config) });
			const ping = (test: TestCaseBuilder, queries = 1) =>
				test
					.use(component)
					.exec("ping", (db) => Promise.all(Array.from({ length: queries }, () => db.command({ ping: 1 }))));
			return { component, ping };
		}
		case "clickhouse": {
			const component = new DataSource("db", { adapter: new ClickHouseAdapter(input.config) });
			return { component, ping: (test) => test.use(component).exec("ping", (db) => db.query({ query: "SELECT 1" })) };
		}
	}
}

function codesOf(error: unknown): unknown[] {
	if (!(error instanceof Error)) return [];
	const inner = error instanceof AggregateError ? error.errors : [];
	return [Reflect.get(error, "code"), ...inner.flatMap(codesOf), ...codesOf(error.cause)].filter(Boolean);
}

/** For a step that has nothing to do with the database */
const network = new DataSource("network", {
	adapter: {
		type: "none",
		config: {},
		init: async () => {},
		dispose: async () => {},
		getClient: () => ({}),
		isConnected: () => true,
		on: () => () => {},
	},
});

async function main(): Promise<void> {
	const { component, ping } = createDatabase();
	const start = performance.now();
	const results = [];
	for (let run = 0; run < (input.runs ?? 1); run++) {
		results.push(
			await scenario({ name: "database", components: [component] }).run(
				testCase("ping", (test) => {
					ping(test).timeout(10_000);
					if (!freezeUrl) return;
					test.use(network).exec("freeze", async () => {
						await fetch(freezeUrl, { headers: { connection: "close" } });
					});
					ping(test, input.queries).timeout(200);
				})
			)
		);
	}
	const end = performance.now();
	const failure = results[0].testCases[0].failure;
	const output: Omit<DataSourceRunOutput, "lag"> = {
		passed: results.map(({ passed }) => passed),
		error: results[0].testCases[0].error,
		code: failure?.code,
		causes: codesOf(failure?.error),
		inspected: inspect(results, { depth: 12, showHidden: true }),
		elapsed: end - start,
	};
	process.once("exit", () => {
		console.log(JSON.stringify({ ...output, lag: performance.now() - end }));
	});
}

void main();
