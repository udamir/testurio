/**
 * Four modules as somebody outside of testurio writes them: a mail server over TCP, a child process, SQLite of Node
 * and files. Five test cases at once, a failure, a limit and an end in the middle, and nothing stays open.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type TestCaseBuilder, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { afterAll, describe, expect, it } from "vitest";
import { send } from "../helpers/smtp-client";
import { database } from "../kit/outside/database";
import { fileWatcher } from "../kit/outside/file-watcher";
import { logProcess } from "../kit/outside/log-process";
import { mailServer } from "../kit/outside/mail-server";

const FOLDER = path.resolve(import.meta.dirname, "../../temp/extend-outside", randomUUID());
const CHILD = path.resolve(import.meta.dirname, "../kit/outside/child.mjs");
mkdirSync(FOLDER, { recursive: true });
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error ?? ""));
const NAMES = ["a", "b", "c", "d", "e"];

type Build = (test: TestCaseBuilder, name: string) => void;
function run(
	components: NonNullable<TestScenarioConfig["components"]>,
	build: Build,
	config: Partial<TestScenarioConfig> = {}
) {
	const scenario = new TestScenario({ name: "s", ...config, components });
	return scenario.run(...NAMES.map((name) => testCase(name, (test) => build(test, name))));
}
const statuses = (result: Awaited<ReturnType<typeof run>>) => result.testCases.map(({ status }) => status);

function isRefused(port: number): Promise<boolean> {
	return new Promise((done) => {
		const socket = connect(port, "127.0.0.1");
		socket.on("connect", () => {
			socket.destroy();
			done(false);
		});
		socket.on("error", () => done(true));
	});
}
const isAlive = (pid: number) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};

describe("T-33: a mail server", () => {
	it("T-33: five test cases at once get their own mail, one fails, and the port is closed", async () => {
		const mail = mailServer("smtp");
		let port = 0;
		const sender = database("app", { tables: { sent: { to: "text" } }, dir: FOLDER });

		const result = await run([mail, sender], (test, name) => {
			const inbox = test.use(mail);
			const rows = test.use(sender);
			rows.insert("sent", { to: name });
			rows.expectRow("sent", { to: name }).assert(() => {
				port = mail.port;
				send(port, `${name}@example.com`, `for ${name}`).catch(() => {});
				return true;
			});
			inbox
				.waitMail({ to: `${name}@example.com` })
				.timeout(2000)
				.assert("subject", ({ subject }) => subject === (name === "c" ? "another" : `for ${name}`));
		});

		expect(statuses(result)).toEqual(["passed", "passed", "failed", "passed", "passed"]);
		expect(await isRefused(port)).toBe(true);
	});
});

describe("T-33: a child process", () => {
	const options = { script: CHILD, args: ["ok"], ready: /listening on (?<port>\d+)/, logDir: FOLDER };

	it("T-33: five test cases at once, one over its limit, the log of the failed one, and no process stays", async () => {
		const child = logProcess("app", options);
		let pid = 0;

		const result = await run([child], (test, name) => {
			const app = test.use(child);
			app.send(`say ${name} ready`);
			app.hasLine(`${name} ready`).assert(() => {
				pid = child.pid ?? 0;
				return true;
			});
			if (name === "b") app.waitLine("never said").timeout(100);
		});

		expect(statuses(result)).toEqual(["passed", expect.not.stringMatching("passed"), "passed", "passed", "passed"]);
		expect(result.testCases[1].attachments?.map(({ name }) => name)).toEqual(["log of app"]);
		expect(isAlive(pid)).toBe(false);
	});

	it("T-33: a process that ends in the middle breaks each test case that waits", async () => {
		const child = logProcess("app", options);
		const begun = performance.now();

		const result = await run([child], (test, name) => {
			const app = test.use(child);
			if (name === "a") app.send("exit 3");
			app.waitLine("never said").timeout(3000);
		});

		expect(statuses(result)).toEqual(Array(5).fill("broken"));
		expect(textOf(result.testCases[4].error)).toContain('"app" has ended with code 3');
		expect(performance.now() - begun).toBeLessThan(2500);
	});
});

describe("T-33: SQLite of Node", () => {
	it("T-33: each test case has its own copy of what init() has written, and all is removed", async () => {
		const db = database("db", { tables: { users: { name: "text" } }, dir: FOLDER });
		const scenario = new TestScenario({ name: "s", components: [db] });
		scenario.init((test) => void test.use(db).insert("users", { name: "base" }));

		const result = await scenario.run(
			...NAMES.map((name) =>
				testCase(name, (test) => {
					const rows = test.use(db);
					rows.insert("users", { name });
					rows.count("users").assert((n) => n === (name === "d" ? 3 : 2));
					rows.expectRow("users", { name: name === "e" ? "nobody" : name }, 100);
				})
			)
		);

		expect(statuses(result)).toEqual(["passed", "passed", "passed", "failed", expect.not.stringMatching("passed")]);
		expect(result.testCases[4].failure?.code).toBe("ERR_RETRY_TIMEOUT");
		expect(textOf(result.testCases[4].error)).toContain('No row in "users"');
		expect(readdirSync(FOLDER).filter((entry) => entry.startsWith("db-"))).toEqual([]);
	});
});

describe("T-33: files", () => {
	it("T-33: five test cases at once see their own folder, one is cut by its limit, and the folders are removed", async () => {
		const root = path.join(FOLDER, "watched");
		const files = fileWatcher("files", root);

		const result = await run(
			[files],
			(test, name) => {
				const watcher = test.use(files);
				watcher.write(`${name}.txt`, name);
				watcher.waitFile(/\.txt$/).assert("own", ({ content }) => content === name);
				if (name === "c") watcher.waitFile("never");
			},
			{ timeout: 1500 }
		);

		expect(statuses(result).filter((status) => status === "passed")).toHaveLength(4);
		expect(result.testCases[2].failure?.code).toBe("ERR_TEST_TIMEOUT");
		await sleep(50);
		expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
	});
});
