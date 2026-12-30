import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Lifetime } from "testurio";
import { defineComponent, isSecretField, moduleError } from "testurio/extend";

export type Kind = "number" | "text";
export type Tables = Record<string, Record<string, Kind>>;
export type Row<C extends Record<string, Kind>> = { [K in keyof C]: C[K] extends "number" ? number : string };
export interface DatabaseOptions<T extends Tables> {
	tables: T;
	secrets?: { [K in keyof T]: keyof T[K] & string }[keyof T][];
	/** For the files of the database and of dumps. Absolute */
	dir: string;
	lifetime?: Lifetime;
}
const isRow = <C extends Record<string, Kind>>(columns: C | undefined, row: Record<string, unknown>): row is Row<C> =>
	Object.entries(columns ?? {}).every(([key, kind]) => typeof row[key] === (kind === "number" ? "number" : "string"));
const where = (row: object) =>
	Object.keys(row)
		.map((key) => `"${key}" = ?`)
		.join(" AND ") || "1";

export function database<T extends Tables>(name: string, { tables, secrets = [], dir, lifetime }: DatabaseOptions<T>) {
	type Name = keyof T & string;
	const insertInto = (db: DatabaseSync, table: string, row: Record<string, string | number>) =>
		db
			.prepare(`INSERT INTO "${table}" VALUES (${Object.keys(tables[table] ?? {}).map(() => "?")})`)
			.run(...Object.keys(tables[table] ?? {}).map((key) => row[key] ?? null));
	const create = (path: string) => {
		rmSync(path, { force: true });
		const db = new DatabaseSync(path);
		for (const [table, columns] of Object.entries(tables))
			db.exec(`CREATE TABLE "${table}" (${Object.entries(columns).map(([key, kind]) => `"${key}" ${kind}`)})`);
		db.close();
	};
	return defineComponent({
		kind: "Database",
		name,
		role: "resource",
		lifetime,
		secrets,
		start: () => {
			const folder = mkdtempSync(join(dir, `${name}-`));
			create(join(folder, "base.db"));
			return { folder, base: join(folder, "base.db") };
		},
		stop: ({ folder }) => rmSync(folder, { recursive: true, force: true }),
		// init() of the next scenario fills an empty database again
		resume: ({ base }) => create(base),
		/** The file of one test case, for the application under test */
		expose: (state) => ({ fileOf: (testCaseId: string) => join(state().folder, `${testCaseId}.db`) }),
		testCase: {
			// init() writes into the base. Each test case gets a copy of it
			open: ({ state, testCase }) => {
				const path = testCase ? join(state.folder, `${testCase.id}.db`) : state.base;
				if (testCase) copyFileSync(state.base, path);
				return new DatabaseSync(path);
			},
			close: (db) => db.close(),
		},
		steps: (make) => ({
			insert: <K extends Name>(table: K, ...rows: Row<T[K]>[]) =>
				make.action(table, async ({ own, record }) => {
					const db = await own();
					for (const row of rows) insertInto(db, table, row);
					record({ request: rows });
				}),
			/** `secret` for a statement that has a password in its text */
			exec: (sql: string, secret = false) =>
				make.action(secret ? "a secret statement" : sql, async ({ own }) => (await own()).exec(sql), { secret }),
			/** The first row that fits, waits until there is one */
			expectRow: <K extends Name>(table: K, filter: Partial<Row<T[K]>>, within = 2000) =>
				make
					.call(table, async ({ own }) => {
						const row = (await own())
							.prepare(`SELECT * FROM "${table}" WHERE ${where(filter)}`)
							.get(...Object.values(filter).map(String));
						const shown = JSON.stringify(filter, (key, value) => (isSecretField(filter, key) ? "***" : value));
						if (!row) throw moduleError("database/NO_ROW", `No row in "${table}" fits ${shown}`);
						const found = { ...row };
						if (!isRow<T[K]>(tables[table], found))
							throw moduleError("database/WRONG_TYPE", `A row of "${table}" has a value of another type ${shown}`);
						return found;
					})
					.retry(() => false, { timeout: within, interval: 20 }),
			count: (table: Name) =>
				make.call(table, async ({ own }) =>
					Number((await own()).prepare(`SELECT count(*) AS n FROM "${table}"`).get()?.n)
				),
			dump: () =>
				make.action(async ({ own, attach, testCase }) => {
					const db = await own();
					const all = Object.fromEntries(
						Object.keys(tables).map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()])
					);
					const path = join(dir, `${name}-${testCase?.id ?? "scenario"}-dump.json`);
					writeFileSync(
						path,
						JSON.stringify(
							all,
							function (this: object, key, value) {
								return isSecretField(this, key) ? "***" : value;
							},
							1
						)
					);
					attach({ name: `tables of ${name}`, contentType: "application/json", path });
				}),
		}),
	});
}
