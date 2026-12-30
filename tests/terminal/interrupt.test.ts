/**
 * Ctrl+C and signals for `testurio run`, in a real terminal.
 */

import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import getPort from "get-port";
import { describe, expect, it } from "vitest";
import { COMMAND_ENV, vitestArguments } from "../helpers/run-vitest";
import { CTRL_C, isAlive, openRun, Terminal } from "../helpers/terminal";
import { openSocket, startWsServer } from "../helpers/ws-peers";

const FILE = "interrupt/interrupt.test.ts";
const STOPPING = "Stopping. Press Ctrl+C again to end at once.";
const isWindows = process.platform === "win32";
/** Of a process that Windows itself has ended because of Ctrl+C: 0xC000013A */
const STATUS_CONTROL_C_EXIT = -1073741510;

const CLEANUP = ["cleanup", "stop own", "dispose", "stopping proxy", "stop proxy"];

async function expectNoProcess(terminal: Terminal, limit = 2000): Promise<void> {
	expect(terminal.pids.length).toBeGreaterThan(0);
	for (const start = Date.now(); terminal.pids.some(isAlive); await delay(20)) {
		if (Date.now() - start > limit) throw new Error(`Still alive: ${terminal.pids.filter(isAlive)}`);
	}
}

function expectFree(port: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const server = createServer().once("error", reject);
		server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
	});
}

const eventsAfter = (terminal: Terminal, event: string) =>
	terminal.events.slice(terminal.events.indexOf(event) + 1).filter((one) => !/after$/.test(one));

/** The second one of a user. A signal that comes sooner counts as the same key */
async function pressAgain(terminal: Terminal): Promise<void> {
	await terminal.untilText(STOPPING);
	await delay(300);
	terminal.press(CTRL_C);
}

/** On Windows `node-pty` tells the end of a process so much later (ms): FLUSH_DATA_INTERVAL */
const END_DELAY = isWindows ? 1000 : 0;

/** Milliseconds from now to the end */
async function timeToEnd(terminal: Terminal): Promise<number> {
	const start = Date.now();
	await terminal.ended();
	return Date.now() - start - END_DELAY;
}

describe("Ctrl+C", { timeout: 90_000 }, () => {
	it("T-73: while a step waits, everything is cleaned up once", async () => {
		const port = await getPort();
		const terminal = openRun([FILE], { HANGS: "step", PROXY_PORT: `${port}` });
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
		expect(terminal.events).toContain("end after");
		expect(terminal.output.split(STOPPING)).toHaveLength(2);
		expect(terminal.output).toContain("The test run was aborted by the user.");
		expect(terminal.output).not.toMatch(/did not stop|exited unexpectedly|Unhandled/);
		await expectNoProcess(terminal);
		await expectFree(port);
	});

	it.runIf(!isWindows).each([
		["SIGINT", 130],
		["SIGTERM", 143],
	])("T-74: %s only to the main process", async (signal, code) => {
		const terminal = openRun([FILE], { HANGS: "step" });
		await terminal.untilEvent("step");
		process.kill(terminal.pid, signal);

		expect(await terminal.ended()).toBe(code);
		expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
		expect(terminal.output).toContain(STOPPING);
		await expectNoProcess(terminal);
	});

	it.runIf(!isWindows)("T-74: SIGTERM to all processes, as a service manager sends it", async () => {
		const terminal = openRun([FILE], { HANGS: "step" });
		await terminal.untilEvent("step");
		for (const pid of [...terminal.pids, terminal.pid]) process.kill(pid, "SIGTERM");

		expect(await terminal.ended()).toBe(143);
		expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
	});

	it("T-73: with -t the aborted test is not a filter without a match", async () => {
		const terminal = openRun([FILE, "-t", "Hangs"], { HANGS: "step" });
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		expect(terminal.output).not.toContain("No test matches");
	});

	it("T-73: the same signal once more by the process that has started the command, as npm does it", async () => {
		const terminal = openRun([FILE], { HANGS: "cleanup" });
		await terminal.untilEvent("cleanup");
		terminal.press(CTRL_C);
		// Two signals at once would be one
		await delay(30);
		if (!isWindows) process.kill(terminal.pid, "SIGINT");

		expect(await terminal.ended()).toBe(130);
		expect(eventsAfter(terminal, "cleanup")).toEqual(CLEANUP.slice(1));
	});

	it.runIf(!isWindows).each([
		["a scenario without a kept component", ["interrupt/parallel-a"], "step", ["cleanup", "stop parallel"]],
		["a kept component after the scenario", [FILE], "starting to stop", ["stop proxy"]],
	])("T-74: SIGTERM to all processes, %s", async (_, files, place, events) => {
		const terminal = openRun(files, { HANGS: place, SLOW_STOP: "1" });
		await terminal.untilEvent(place);
		for (const pid of [...terminal.pids, terminal.pid]) process.kill(pid, "SIGTERM");

		expect(await terminal.ended()).toBe(143);
		expect(eventsAfter(terminal, place)).toEqual(events);
	});

	describe("in watch mode", () => {
		it("T-73: Ctrl+C while a step waits", async () => {
			const terminal = openRun([FILE, "--watch"], { HANGS: "step", POLL_WATCH: "1" });
			await terminal.untilEvent("step");
			terminal.press(CTRL_C);

			expect(await terminal.ended()).toBe(130);
			expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
			await expectNoProcess(terminal);
		});

		it("T-75: two presses while the cleanup waits forever", async () => {
			const terminal = openRun([FILE, "--watch"], { HANGS: "stopping proxy", POLL_WATCH: "1" });
			await terminal.untilEvent("stopping proxy");
			terminal.press(CTRL_C);
			await delay(300);
			terminal.press(CTRL_C);

			expect(await timeToEnd(terminal)).toBeLessThan(1000);
			expect(terminal.exitCode).toBe(130);
			// Vitest has read the first press as a key, so this one is the second
			expect(terminal.output).not.toContain("Press Ctrl+C again");
			await expectNoProcess(terminal);
		});

		it.runIf(!isWindows)("T-74: SIGTERM to the main process", async () => {
			const terminal = openRun([FILE, "--watch"], { HANGS: "step", POLL_WATCH: "1" });
			await terminal.untilEvent("step");
			process.kill(terminal.pid, "SIGTERM");

			expect(await terminal.ended()).toBe(143);
			expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
			await expectNoProcess(terminal);
		});

		it.runIf(!isWindows)("T-74: SIGTERM while it waits for a change", { timeout: 130_000 }, async () => {
			// The only case that does not poll, so with the watcher that users have. It may be slow on macOS: Vite waits
			// for the service of the system for changes of files, also when the machine has nothing to do.
			const terminal = openRun([FILE, "--watch"]);
			// Vitest starts slowly on a busy machine
			await terminal.untilText("press q to quit", 1, 75_000);
			process.kill(terminal.pid, "SIGTERM");

			expect(await terminal.ended()).toBe(143);
			await expectNoProcess(terminal);
		});
	});

	describe("T-75: the cleanup waits forever", () => {
		it("one press: it ends after the limits", async () => {
			const terminal = openRun([FILE], { HANGS: "cleanup" });
			await terminal.untilEvent("cleanup");
			terminal.press(CTRL_C);

			expect(await timeToEnd(terminal)).toBeLessThan(5000);
			expect(terminal.exitCode).toBe(130);
			expect(eventsAfter(terminal, "cleanup")).toEqual(CLEANUP.slice(1));
		});

		it("two presses: it ends at once", async () => {
			const terminal = openRun([FILE], { HANGS: "stopping proxy" });
			await terminal.untilEvent("stopping proxy");
			terminal.press(CTRL_C);
			await pressAgain(terminal);

			expect(await timeToEnd(terminal)).toBeLessThan(1000);
			expect(terminal.exitCode).toBe(130);
			await expectNoProcess(terminal);
		});
	});

	it("T-76: the second press while the cleanup blocks the process", async () => {
		const terminal = openRun([FILE], { HANGS: "busy cleanup" });
		await terminal.untilEvent("cleanup");
		terminal.press(CTRL_C);
		await pressAgain(terminal);

		expect(await timeToEnd(terminal)).toBeLessThan(1000);
		expect(terminal.exitCode).toBe(130);
		await expectNoProcess(terminal);
	});

	describe("T-77: before a test runs", () => {
		it("files load: the run ends", async () => {
			const terminal = openRun([FILE], { HANGS: "load" });
			await terminal.untilEvent("load");
			terminal.press(CTRL_C);

			expect(await terminal.ended()).toBe(130);
			expect(terminal.events).toEqual(["load"]);
			await expectNoProcess(terminal);
		});

		it.each([
			["a component starts", "starting proxy", ["stop own", "dispose"]],
			["init() runs", "init", CLEANUP],
		])("%s: the components stop, no test runs", async (_, place, events) => {
			const terminal = openRun([FILE], { HANGS: place });
			await terminal.untilEvent(place);
			terminal.press(CTRL_C);

			expect(await timeToEnd(terminal)).toBeLessThan(5000);
			expect(terminal.exitCode).toBe(130);
			expect(eventsAfter(terminal, place)).toEqual(events);
			expect(terminal.events).not.toContain("begin step");
			await expectNoProcess(terminal);
		});

		const config = ["--", "--config", "interrupt/slow.config.ts"];

		it("the config loads: it ends at once", async () => {
			const terminal = openRun([FILE, ...config], { HANGS: "config" });
			await terminal.untilEvent("config");
			terminal.press(CTRL_C);

			expect(await timeToEnd(terminal)).toBeLessThan(1000);
			expect(terminal.exitCode).toBe(130);
		});

		it("a reporter gets ready: no test runs", async () => {
			const terminal = openRun([FILE, ...config], { HANGS: "reporter" });
			await terminal.untilEvent("reporter");
			terminal.press(CTRL_C);

			expect(await terminal.ended()).toBe(130);
			expect(terminal.events).not.toContain("begin step");
			expect(terminal.events.filter((event) => event.startsWith("start ")).length).toBe(
				terminal.events.filter((event) => event.startsWith("stop ")).length
			);
		});

		it("the command itself starts: it ends at once", async () => {
			const terminal = openRun([FILE]);
			await delay(150);
			terminal.press(CTRL_C);
			// Or by the signal itself, when it comes before the handler
			expect([130, isWindows ? STATUS_CONTROL_C_EXIT : 1002]).toContain(await terminal.ended());
			const count = (word: string) => terminal.events.filter((event) => event.startsWith(`${word} `)).length;
			expect(count("stop")).toBe(count("start"));
		});
	});

	/** Threads get no signal at all */
	describe.each<[string, string[], NodeJS.Signals | undefined]>([
		["Ctrl+C, threads", ["--", "--pool", "threads"], undefined],
		...(isWindows
			? []
			: [
					["SIGTERM only to the main process", [], "SIGTERM"] satisfies [string, string[], NodeJS.Signals],
					["SIGTERM, threads", ["--", "--pool", "threads"], "SIGTERM"] satisfies [string, string[], NodeJS.Signals],
				]),
	])("One signal is enough: %s", (_, args, signal) => {
		it.each([
			["load", []],
			["starting proxy", ["stop own", "dispose"]],
			["init", CLEANUP],
			["step", CLEANUP],
			["cleanup", CLEANUP.slice(1)],
			["stopping proxy", []],
		])("%s", async (place, events) => {
			const terminal = openRun([FILE, ...args], { HANGS: place });
			await terminal.untilEvent(place);
			if (signal) process.kill(terminal.pid, signal);
			else terminal.press(CTRL_C);

			expect(await timeToEnd(terminal)).toBeLessThan(10_000);
			expect(terminal.exitCode).toBe(signal ? 143 : 130);
			expect(eventsAfter(terminal, place)).toEqual(events);
			await expectNoProcess(terminal);
		});

		it("a later file never ends to load: the kept component stops", async () => {
			const terminal = openRun(["interrupt/later-load", ...args], {});
			await terminal.untilEvent("load");
			if (signal) process.kill(terminal.pid, signal);
			else terminal.press(CTRL_C);

			expect(await timeToEnd(terminal)).toBeLessThan(10_000);
			expect(terminal.exitCode).toBe(signal ? 143 : 130);
			expect(terminal.events.filter((event) => /^(start|stop) /.test(event))).toEqual(["start kept", "stop kept"]);
			await expectNoProcess(terminal);
		});
	});

	it("T-73: the handlers of the user run too, whenever they were added", async () => {
		const terminal = openRun([FILE, "--", "--config", "interrupt/handlers.config.ts"], { HANGS: "step" });
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		const events = eventsAfter(terminal, "step");
		expect(events.filter((event) => !event.startsWith("handler"))).toEqual(CLEANUP);
		expect(events.filter((event) => event.startsWith("handler")).sort()).toEqual(
			["config", "configResolved", "configureServer", "configureVitest", "onInit"].map((place) => `handler ${place}`)
		);
	});

	it.runIf(!isWindows)("T-74: SIGTERM while Vite has a server, which would end the process", async () => {
		const terminal = openRun([FILE, "--", "--api.port", `${await getPort()}`], { HANGS: "step" });
		await terminal.untilEvent("step");
		process.kill(terminal.pid, "SIGTERM");

		expect(await terminal.ended()).toBe(143);
		expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
	});

	it("One signal is enough: a file never ends to load in watch mode", async () => {
		const terminal = openRun(["interrupt/later-load", "--watch"], { POLL_WATCH: "1" });
		await terminal.untilEvent("load");
		terminal.press(CTRL_C);
		expect(await terminal.ended()).toBe(130);
		expect(eventsAfter(terminal, "load")).toEqual(["stop kept"]);
		await expectNoProcess(terminal);
	});

	describe("the teardown of globalSetup never ends", () => {
		const open = async (teardown: "hangs" | "works") => {
			const args = [FILE, "--", "--config", "interrupt/slow.config.ts"];
			const terminal = openRun(args, { HANGS: "step", TEARDOWN: teardown });
			await terminal.untilEvent("step");
			terminal.press(CTRL_C);
			await terminal.untilEvent("teardown");
			return terminal;
		};

		it("T-75: one press: it ends with the code of the signal when nothing keeps the process alive", async () => {
			const terminal = await open("hangs");
			expect(await terminal.ended()).toBe(130);
			expect(eventsAfter(terminal, "step")).toEqual([...CLEANUP, "teardown"]);
		});

		it("T-75: two presses: it ends at once", async () => {
			const terminal = await open("works");
			await pressAgain(terminal);
			expect(await timeToEnd(terminal)).toBeLessThan(700);
			expect(terminal.exitCode).toBe(130);
		});
	});

	it("T-73: three files one after another: the later ones do not start", async () => {
		const terminal = openRun(["interrupt/parallel"]);
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		expect(eventsAfter(terminal, "step")).toEqual(["cleanup", "stop parallel"]);
		await expectNoProcess(terminal);
	});

	it("T-77: three files at the same time", async () => {
		const terminal = openRun(["interrupt/parallel", "--parallel", "--max-workers", "3"]);
		await terminal.until("three steps", () => terminal.events.filter((event) => event === "step").length === 3);
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		expect(terminal.pids).toHaveLength(3);
		for (const event of ["cleanup", "stop parallel"]) {
			expect(terminal.events.filter((one) => one === event)).toHaveLength(3);
		}
		await expectNoProcess(terminal);
	});
});

describe("T-100: a kept proxy with a client from outside", { timeout: 90_000 }, () => {
	async function openWithClient(env: Record<string, string>) {
		const port = await getPort();
		const backend: number[] = [];
		const backendPort = await startWsServer((socket) => socket.on("close", (code) => backend.push(code)));
		const terminal = openRun([FILE], { PROXY_PORT: `${port}`, BACKEND_PORT: `${backendPort}`, ...env });
		await terminal.untilEvent(env.HANGS);
		const client = await openSocket(port);
		const closed = new Promise<number>((resolve) => client.once("close", resolve));
		return { terminal, port, closed, backend };
	}

	it.each([["step"], ["init"], ["stopping proxy"]])("Ctrl+C at %s", async (place) => {
		const { terminal, port, closed, backend } = await openWithClient({ HANGS: place });
		terminal.press(CTRL_C);
		if (place !== "stopping proxy") {
			expect(await terminal.ended()).toBe(130);
			expect(terminal.events.filter((event) => event === "stop proxy")).toHaveLength(1);
			// The end of WebSocket without a reason. 1006 would be a connection that just breaks
			expect(await closed).toBe(1005);
			await expect.poll(() => backend).toEqual([1005]);
		} else {
			// The stop itself waits: its limit is 5 s
			expect(await timeToEnd(terminal)).toBeLessThan(10_000);
			expect(terminal.exitCode).toBe(130);
			expect(terminal.output).toMatch(/AsyncServer "proxy" did not stop/);
		}
		await expectNoProcess(terminal);
		await expectFree(port);
	});

	it("a second press ends it at once", async () => {
		const { terminal, port } = await openWithClient({ HANGS: "stopping proxy" });
		terminal.press(CTRL_C);
		await pressAgain(terminal);
		expect(await timeToEnd(terminal)).toBeLessThan(1000);
		await expectNoProcess(terminal);
		await expectFree(port);
	});

	it("a failed stop at the end of a normal run", async () => {
		const terminal = openRun([FILE], { FAILING_STOP: "1" });
		expect(await terminal.ended()).toBe(1);
		expect(terminal.output).toMatch(/Tests {2}2 passed/);
		expect(terminal.output).toContain('AsyncServer "proxy" did not stop cleanly: still in use.');
	});
});

/** What the docs say about a run without the command */
describe("T-78: plain Vitest", { timeout: 90_000 }, () => {
	it("vitest run: nothing stays behind, but nothing is cleaned up", async () => {
		const port = await getPort();
		const terminal = new Terminal(vitestArguments(["run", FILE]), { HANGS: "step", PROXY_PORT: `${port}` });
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		expect(eventsAfter(terminal, "step")).toEqual([]);
		await expectNoProcess(terminal);
		await expectFree(port);
	});

	it("watch mode: Vitest reads the key itself, and everything is cleaned up", async () => {
		// Vite needs up to a minute to close after it has compiled the sources of all packages
		const terminal = new Terminal(vitestArguments(["--watch", FILE]), {
			...COMMAND_ENV,
			HANGS: "step",
			POLL_WATCH: "1",
		});
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		await terminal.ended();
		expect(eventsAfter(terminal, "step")).toEqual(CLEANUP);
		await expectNoProcess(terminal);
	});
});

describe("a kept component that needs a server of globalSetup", { timeout: 90_000 }, () => {
	const open = (env: Record<string, string>, ...more: string[]) =>
		openRun(["setup-server/data", ...more, "--", "--config", "setup-server/data.config.ts"], env);

	it.each(["0", "50", "200"])("Ctrl+C, the stop takes %s ms: it ends before the teardown", async (SLOW) => {
		const terminal = open({ HANGS: "1", SLOW });
		await terminal.untilEvent("step");
		terminal.press(CTRL_C);

		expect(await terminal.ended()).toBe(130);
		expect(terminal.events).toEqual(["step", "stopping", "data removed", "teardown"]);
		await expectNoProcess(terminal);
	});

	it.each([
		["after Ctrl+C", "1"],
		["at a normal end", ""],
	])("the stop never ends %s: Ctrl+C ends the wait at once", async (_, HANGS) => {
		const terminal = open({ HANGS, SLOW: "forever" });
		await terminal.untilEvent("step");
		if (HANGS) terminal.press(CTRL_C);
		await terminal.untilEvent("stopping");
		if (!HANGS) terminal.press(CTRL_C);
		await pressAgain(terminal);

		expect(await timeToEnd(terminal)).toBeLessThan(1000);
		expect(terminal.exitCode).toBe(130);
		expect(terminal.events).not.toContain("teardown");
		await expectNoProcess(terminal);
	});

	it("watch mode does not wait for the stop", async () => {
		const terminal = open({ SLOW: "3000", POLL_WATCH: "1" }, "--watch");
		await terminal.untilText("Waiting for file changes");
		expect(terminal.events).not.toContain("data removed");
		await terminal.untilEvent("data removed");
		terminal.press("q");
		expect(await terminal.ended()).toBe(0);
		expect(terminal.events).toEqual(["step", "stopping", "data removed", "teardown"]);
	});
});
