import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { defineComponent, event, moduleError, timeLimit } from "testurio/extend";

const line = event<string>("line");
export interface ProcessOptions {
	script: string;
	args?: string[];
	/** The line that says that it is ready. A group `port` in it gives the port */
	ready: RegExp;
	readyTimeout?: number;
	killAfter?: number;
	/** Where the logs of failed test cases are written. Absolute */
	logDir: string;
}
const hit = (pattern: string | RegExp) => (text: string) =>
	typeof pattern === "string" ? text.includes(pattern) : pattern.test(text);

export const logProcess = (
	name: string,
	{ script, args = [], ready, readyTimeout = 5000, killAfter = 1000, logDir }: ProcessOptions
) =>
	defineComponent({
		kind: "Process",
		name,
		role: "resource",
		start: async ({ emit, fail, warn }) => {
			const log: string[] = [];
			const child = spawn(process.execPath, [script, ...args], { stdio: "pipe" });
			const state = { log, child, ended: once(child, "close"), port: 0, isReady: false, isStopping: false, warn };
			const tail = () => log.slice(-5).join("\n");
			await new Promise<void>((done, broken) => {
				const limit = timeLimit(readyTimeout);
				const timer =
					limit === undefined
						? undefined
						: setTimeout(() => {
								child.kill("SIGKILL");
								broken(
									moduleError(
										"process/NOT_READY",
										`"${name}" was not ready in ${limit} ms. Its log ends with:\n${tail()}`,
										{ fix: `Check \`ready\`: ${ready}` }
									)
								);
							}, limit);
				const read = (text: string) => {
					log.push(text);
					const found = ready.exec(text);
					if (found) {
						state.port = Number(found.groups?.port ?? 0);
						clearTimeout(timer);
						state.isReady = true;
						done();
					}
					emit(line, text).catch(fail);
				};
				for (const input of [child.stdout, child.stderr]) createInterface({ input }).on("line", read);
				child.on("close", (exitCode, signal) => {
					clearTimeout(timer);
					const error = moduleError(
						"process/ENDED",
						`"${name}" has ended with ${signal ?? `code ${exitCode}`}. Its log ends with:\n${tail()}`
					);
					broken(error);
					// After a start that has failed, fail() would tell the same a second time
					if (!state.isReady || state.isStopping) return;
					fail(error);
				});
			});
			return state;
		},
		stop: async (state) => {
			state.isStopping = true;
			state.child.kill("SIGTERM");
			let isKilled = false;
			const timer = setTimeout(() => {
				isKilled = state.child.kill("SIGKILL");
			}, killAfter);
			await state.ended;
			clearTimeout(timer);
			if (isKilled) state.warn("process/KILLED", `"${name}" did not end within ${killAfter} ms and was killed`);
		},
		testCaseFailed: ({ state, attach, testCase }) => {
			const path = join(logDir, `${name}-${testCase.id}.log`);
			writeFileSync(path, state.log.join("\n"));
			attach({ name: `log of ${name}`, contentType: "text/plain", path });
		},
		expose: (state) => ({
			get port() {
				return state().port;
			},
			get pid() {
				return state().child.pid;
			},
		}),
		steps: (make) => ({
			send: (command: string) =>
				make.action(command, ({ state }) => {
					state.child.stdin.write(`${command}\n`);
				}),
			waitLine: (pattern: string | RegExp) => make.wait(line, { label: `${pattern}`, matcher: hit(pattern) }),
			/** A line that may have come at any time, also before this test case */
			hasLine: (pattern: string | RegExp) =>
				make
					.call(`${pattern}`, ({ state }) => state.log.find(hit(pattern)))
					.retry((found): found is undefined => found === undefined, { timeout: 2000, interval: 20 }),
		}),
	});
