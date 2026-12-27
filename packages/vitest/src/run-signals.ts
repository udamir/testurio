/**
 * Ctrl+C and SIGTERM in the main process of `testurio run`. Vitest itself ends its workers before their cleanup.
 */

import { setTimeout as delay } from "node:timers/promises";
import cliCursor from "cli-cursor";
import type { Vitest } from "vitest/node";

const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;
type Signal = keyof typeof EXIT_CODES;
const SIGNALS: readonly Signal[] = ["SIGINT", "SIGTERM"];

/**
 * A signal so soon after the first one is the same key (ms): the terminal sends it to all processes, and npm, which has
 * started the command, sends it on.
 */
const SAME_KEY = 300;

/** By their names: functions of Vitest and of Vite that end the process, without the cleanup of the tests */
const FOREIGN_HANDLERS = ["onExit", "parentSigtermCallback"];

/** A file that still loads so long after the signal never ends to load (ms) */
const LOAD_LIMIT = 1000;

export class RunSignals {
	/** Set by the first signal */
	exitCode?: number;
	private firstAt = Number.NEGATIVE_INFINITY;
	private vitest?: Vitest;
	/** Workers may run, so that there is something to clean up */
	private hasStarted = false;
	private isRunning = false;
	/** Those of the user */
	private known = new Map<Signal, readonly NodeJS.SignalsListener[]>();

	/** @param hasKept - Whether components run that are kept until the end of the run */
	constructor(private readonly hasKept: () => boolean) {
		for (const signal of SIGNALS) process.on(signal, this.handle);
		// Vitest sets its own code at the end of a run
		process.once("exit", () => {
			process.exitCode = this.exitCode ?? process.exitCode;
			// Vitest hides it first of all, and shows it again only when it has read its config
			cliCursor.show(process.stdout);
		});
	}

	/** Before Vitest adds its own: the config of the user is loaded and may have added some */
	remember(): void {
		if (this.vitest) return;
		this.known = new Map(SIGNALS.map((signal) => [signal, process.listeners(signal)]));
	}

	/** Removes the handlers of Vitest. After a changed config it does not add them again. */
	takeOver(vitest: Vitest): void {
		for (const signal of SIGNALS) {
			const known = this.known.get(signal);
			for (const listener of process.listeners(signal)) {
				if (this.vitest || known?.includes(listener) || !FOREIGN_HANDLERS.includes(listener.name)) continue;
				process.off(signal, listener);
			}
		}
		this.vitest = vitest;
	}

	start(): void {
		this.hasStarted = true;
	}

	/** After each run */
	end(): void {
		this.isRunning = false;
		if (this.isKeyTaken()) this.exitCode ??= EXIT_CODES.SIGINT;
	}

	/** The first files of a run load */
	filesQueued(): void {
		const { vitest } = this;
		this.isRunning = true;
		vitest?.onCancel(this.endLoading);
		// Vitest forgets a cancel that came while its reporters started. A second one that it does not need kills the workers.
		if (this.exitCode !== undefined && vitest && Reflect.get(vitest, "isCancelling") === false) this.cancel();
	}

	private readonly handle = (signal: Signal): void => {
		if (performance.now() - this.firstAt < SAME_KEY) return;
		const isSecond = this.exitCode !== undefined || this.isKeyTaken();
		this.exitCode ??= EXIT_CODES[signal];
		if (isSecond || !this.hasStarted) process.exit(this.exitCode);
		this.firstAt = performance.now();
		process.stderr.write("\nStopping. Press Ctrl+C again to end at once.\n");
		this.cancel();
	};

	/**
	 * Vitest waits for a file until it is loaded. When this never ends, the run would never end, so its process is
	 * ended: no test of the file has run, and there is nothing to clean up. A kept component stops before.
	 */
	private readonly endLoading = async (reason: string): Promise<void> => {
		const { vitest } = this;
		if (!vitest || reason !== "keyboard-input") return;
		const isActive = (state: string) => state === "queued" || state === "pending";
		for (let since = performance.now(); this.isRunning; await delay(100, undefined, { ref: false })) {
			const active = vitest.state
				.getTestModules()
				.map((module) => module.state())
				.filter(isActive);
			const onlyLoads = active.length > 0 && active.every((state) => state === "queued");
			if (!onlyLoads || this.hasKept()) since = performance.now();
			// The second cancel does not wait for the processes
			if (performance.now() - since > LOAD_LIMIT) return vitest.cancelCurrentRun("keyboard-input");
		}
	};

	/** In watch mode Vitest reads the first Ctrl+C as a key and stops. Then it gives the terminal back. */
	private isKeyTaken(): boolean {
		return this.vitest?.config.watch === true && process.stdin.isTTY && !process.stdin.isRaw;
	}

	private async cancel(): Promise<void> {
		const { vitest } = this;
		if (!vitest) return;
		// An error of the run is that of startVitest() too
		await vitest.cancelCurrentRun("keyboard-input").catch(() => {});
		if (vitest.shouldKeepServer()) await vitest.exit(true);
	}
}
