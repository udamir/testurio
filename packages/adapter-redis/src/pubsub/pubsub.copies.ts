/**
 * One message for the copies that Redis sends for each pattern.
 *
 * Redis sends the copies of one message directly behind each other, and it answers a command after all that it
 * has sent before. So the last copy has arrived when another message begins, when Redis has answered `PING`,
 * or when no other name can match. The rules of the patterns stay with Redis.
 */

import { setTimeout as sleep } from "node:timers/promises";

/** What is needed of ioredis */
interface PatternConnection {
	readonly status: string;
	ping(): Promise<unknown>;
	psubscribe(name: string): Promise<unknown>;
	punsubscribe(name: string): Promise<unknown>;
}

/** Runs when all copies are there. `names` has the subscriptions that match, the earliest first. */
type Deliver = (channel: string, content: Buffer, names: readonly string[]) => Promise<void>;

interface OpenMessage {
	readonly channel: string;
	readonly content: Buffer;
	readonly names: Set<string>;
	/** Whether the subscriptions were the same from the first copy to the last */
	isSettled: boolean;
}

/** Between two attempts to reach the server (ms) */
const RETRY_DELAY = 10;

/** A name without these characters matches only itself */
const mayMatch = (name: string, channel: string) => name === channel || /[*?[\\]/.test(name);

export class PatternCopies {
	/** All that Redis may know: from the call of subscribe() to the answer to unsubscribe() */
	private readonly names = new Set<string>();
	/** By channel, as long as the subscriptions stay the same */
	private readonly copiesOf = new Map<string, number>();
	/** Subscriptions that change at the moment */
	private changes = 0;
	/** The message whose copies arrive */
	private open?: OpenMessage;

	constructor(
		private readonly connection: PatternConnection,
		private readonly deliver: Deliver
	) {}

	async subscribe(name: string): Promise<void> {
		this.names.add(name);
		await this.change(() => this.connection.psubscribe(name));
	}

	async unsubscribe(name: string): Promise<void> {
		await this.change(() => this.connection.punsubscribe(name));
		this.names.delete(name);
	}

	/** When the call fails, Redis may still do it later. Then the change does not end, and nothing is counted any more. */
	private async change(call: () => Promise<unknown>): Promise<void> {
		this.changes++;
		this.forgetCounts();
		await call();
		this.changes--;
	}

	private forgetCounts(): void {
		this.copiesOf.clear();
		if (this.open) this.open.isSettled = false;
	}

	add(name: string, channel: string, content: Buffer): void {
		let { open } = this;
		if (!open || open.channel !== channel || open.names.has(name) || !open.content.equals(content)) {
			void this.finish();
			open = { channel, content, names: new Set(), isSettled: this.changes === 0 };
			this.open = open;
			void this.askForRest(open);
		}
		open.names.add(name);
		if (this.isComplete(open)) void this.finish();
	}

	private isComplete({ channel, names, isSettled }: OpenMessage): boolean {
		const copies = isSettled ? this.copiesOf.get(channel) : undefined;
		if (copies !== undefined) return names.size === copies;
		return [...this.names].every((name) => names.has(name) || !mayMatch(name, channel));
	}

	/** The answer to `PING` comes behind the last copy */
	private async askForRest(message: OpenMessage): Promise<void> {
		// Copies that have arrived together need no question
		await Promise.resolve();
		while (this.open === message && this.connection.status === "ready") {
			// A user who may not call PING gets an answer as well
			const isAnswered = await this.connection.ping().then(
				() => true,
				(error: Error) => error.name === "ReplyError"
			);
			if (this.open !== message) return;
			if (isAnswered) return this.finish();
			await sleep(RETRY_DELAY);
		}
	}

	private async finish(): Promise<void> {
		const { open } = this;
		if (!open) return;
		this.open = undefined;
		if (open.isSettled) this.copiesOf.set(open.channel, open.names.size);
		const matching = [...this.names].filter((name) => open.names.has(name));
		// A name that was unsubscribed in the meantime comes last
		await this.deliver(open.channel, open.content, [...new Set([...matching, ...open.names])]);
	}

	/** The connection was lost, and the rest of the copies with it. Resolves when the message was delivered. */
	async disconnected(): Promise<void> {
		this.forgetCounts();
		await this.finish();
	}
}
