/**
 * ioredis without a server.
 */

import { EventEmitter } from "node:events";

export type Outcome = [Error | null, unknown];

/** What the adapters use of ioredis */
export class FakeRedis extends EventEmitter {
	static created: FakeRedis[] = [];
	/** Whether connect() waits until the test calls open() */
	static isSlow = false;

	status = "wait";
	quits = 0;
	disconnects = 0;
	results: Outcome[] | null = [];
	private refuse?: (error: Error) => void;

	constructor(readonly options: { host?: string; port?: number; commandTimeout?: number }) {
		super();
		FakeRedis.created.push(this);
	}

	async connect(): Promise<void> {
		this.status = "connecting";
		if (FakeRedis.isSlow) {
			await new Promise<void>((resolve, reject) => {
				this.refuse = reject;
				this.once("ready", resolve);
			});
			return;
		}
		this.open();
	}

	open(): void {
		this.status = "ready";
		this.emit("ready");
	}

	async quit(): Promise<string> {
		this.quits++;
		await Promise.resolve();
		this.end();
		return "OK";
	}

	disconnect(): void {
		this.disconnects++;
		this.end();
		this.refuse?.(new Error("Connection is closed."));
	}

	private end(): void {
		this.emit("close");
		this.status = "end";
		this.emit("end");
	}

	async psubscribe(): Promise<number> {
		return 1;
	}

	/** The server does not answer */
	ping(): Promise<never> {
		return new Promise(() => {});
	}

	async publish(): Promise<number> {
		return 1;
	}

	pipeline() {
		return { publish: () => {}, exec: async () => this.results };
	}
}
