/**
 * In the worker: collects the steps of a running try for the live view.
 */

// Named imports: fake timers of a test do not change them
import { clearTimeout, setTimeout } from "node:timers";
import type { StepMessage } from "../messages";

/** Time between two messages (ms), below that between two drawings */
const INTERVAL = 50;

/**
 * One message costs more than a short step takes. So the changes of an interval go together, and a test that is over
 * before the first message sends none: nobody would see it.
 */
export class StepSender {
	/** The latest state of each step, by its number */
	private readonly changed = new Map<number, StepMessage>();
	private timer?: NodeJS.Timeout;
	private isStopped = false;

	constructor(private readonly send: (steps: StepMessage[]) => void) {}

	add(step: StepMessage): void {
		if (this.isStopped) return;
		this.changed.set(step.stepNumber, step);
		this.timer ??= setTimeout(() => this.flush(), INTERVAL).unref();
	}

	/** The try has ended */
	stop(): void {
		this.isStopped = true;
		clearTimeout(this.timer);
		this.changed.clear();
	}

	private flush(): void {
		this.timer = undefined;
		const steps = [...this.changed.values()];
		this.changed.clear();
		this.send(steps);
	}
}
