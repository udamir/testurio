/**
 * For browser-signals: loaded into each process of a run, and writes into the file TRACE what a signal does there.
 * Playwright's listener is only looked at, by its name.
 */

const { appendFileSync } = require("node:fs");
const childProcess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { Socket } = require("node:net");

const role = /workers[\\/](watchdog|forks)\.js/.exec(process.argv[1] ?? "")?.[1] ?? "main";
const note = (what) => appendFileSync(process.env.TRACE, `${JSON.stringify({ role, pid: process.pid, what })}\n`);

// Vitest gives its watchdog no NODE_OPTIONS
const { fork } = childProcess;
childProcess.fork = (file, args, options) =>
	fork(file, args, /watchdog\.js/.test(file) ? { ...options, execArgv: ["--require", __filename] } : options);
syncBuiltinESMExports();

const kill = process.kill.bind(process);
process.kill = (pid, signal) => {
	// Before it: a watchdog that has sent it may end at once. The other one only when it was sent.
	if (role === "watchdog" && signal) note(`${signal} to ${pid}`);
	const isBrowser = role === "forks" && signal && pid < 0;
	try {
		const result = kill(pid, signal);
		if (isBrowser) note("killed the browser");
		return result;
	} catch (error) {
		if (isBrowser) note("could not kill the browser");
		throw error;
	}
};

process.on("newListener", (event, listener) => {
	if (event === "SIGINT" && listener.name === "sigintHandler") note("Playwright listens");
});
process.on("removeListener", (event, listener) => {
	if (event !== "SIGINT" || listener.name !== "sigintHandler") return;
	// Later: Playwright kills the browser right after it, and to write a file takes long enough to be killed in between
	process.nextTick(note, "Playwright listens no longer");
});
const { emit } = process;
process.emit = function (event, ...args) {
	if (event === "SIGINT") note("SIGINT");
	return Reflect.apply(emit, this, [event, ...args]);
};

const { write } = Socket.prototype;
Socket.prototype.write = function (...args) {
	const result = Reflect.apply(write, this, args);
	if (String(args[0]).includes('"Browser.close"') && this.writableLength === 0) note("asked the browser to close");
	return result;
};
