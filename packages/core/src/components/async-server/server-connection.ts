/**
 * One client of an AsyncServer, with the order of its messages.
 */

import { withLimit } from "../../execution/time-limit";
import type { DisconnectReason, IAsyncClientAdapter } from "../../protocols/base";
import { createDeferred } from "../../utils";
import { CLOSE_LIMIT } from "../base/connection-traffic";
import type { Step } from "../base/step.types";

/** Runs tasks one after another. A task that fails does not stop the following ones. */
export class TaskQueue {
	private last: Promise<void> = Promise.resolve();

	constructor(private readonly onError: (error: unknown) => void) {}

	add(task: () => void | Promise<void>): void {
		this.last = this.last.then(task).catch(this.onError);
	}
}

export class ServerConnection {
	readonly arrivedAt = performance.now();
	/** Messages of the client, and at last the end of the connection */
	readonly messages: TaskQueue;
	/** Events of the backend of a proxy, and at last the end of its connection */
	readonly events: TaskQueue;
	/** Resolved when the end of the connection has been handled */
	readonly done = createDeferred<void>();
	/** Connection of a proxy to its backend; undefined when there is none, which was reported then */
	backend: Promise<IAsyncClientAdapter | undefined> = Promise.resolve(undefined);
	/** Test case that has linked it. The hooks of others do not get its messages. */
	owner?: string;
	/** How it ended, set at once */
	ending?: string;
	/** Its end has been handled, after all its messages */
	isDone = false;
	/** The wait step of each test case that its end was for */
	readonly endTakenBy = new Map<string | undefined, Step>();
	/** Set while the server closes it: the hooks of its end have not run yet */
	closing?: Promise<void>;
	/** State of the connection hooks when it was last offered to them */
	offeredAt = -1;

	/** @param arrivedIn - Test cases that used the server when it arrived */
	constructor(
		readonly adapter: IAsyncClientAdapter,
		readonly arrivedIn: ReadonlySet<string>,
		onError: (error: unknown) => void
	) {
		this.messages = new TaskQueue(onError);
		this.events = new TaskQueue(onError);
	}

	/** Close it on behalf of the test */
	async close(reason?: DisconnectReason): Promise<void> {
		this.closing = withLimit(this.done.promise, CLOSE_LIMIT, () => new Error("not confirmed"))
			.catch(() => {})
			.finally(() => {
				this.closing = undefined;
			});
		await this.adapter.close(reason);
	}

	get isOpen(): boolean {
		return this.ending === undefined && this.adapter.isConnected;
	}

	/** Matchers can rely on an object, also when the protocol has no context */
	get context(): unknown {
		return this.adapter.context ?? {};
	}
}
