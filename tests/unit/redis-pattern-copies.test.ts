/**
 * The copies that Redis sends of a message, one for each pattern, become one message. Redis and the network are
 * replaced here, because only then a test decides which copies arrive together.
 */

import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { PatternCopies } from "../../packages/adapter-redis/src/pubsub/pubsub.copies";

type Copy = [name: string, content?: string, channel?: string];

class FakeConnection {
	status = "ready";
	/** Each question that has no answer yet */
	readonly pings: PromiseWithResolvers<unknown>[] = [];
	/** Calls of subscribe and unsubscribe that have no answer yet */
	readonly changes: PromiseWithResolvers<unknown>[] = [];
	/** Whether Redis answers them at once */
	isFast = true;
	asked = 0;

	ping(): Promise<unknown> {
		this.asked++;
		const answer = Promise.withResolvers<unknown>();
		this.pings.push(answer);
		return answer.promise;
	}

	private async change(): Promise<unknown> {
		if (this.isFast) return 1;
		const answer = Promise.withResolvers<unknown>();
		this.changes.push(answer);
		return answer.promise;
	}

	psubscribe = () => this.change();
	punsubscribe = () => this.change();
}

const replyError = Object.assign(new Error("NOPERM this user has no permissions to run the 'ping' command"), {
	name: "ReplyError",
});

async function subscribed(...names: string[]) {
	const redis = new FakeConnection();
	const got: string[] = [];
	const copies = new PatternCopies(redis, async (channel, content, matching) => {
		got.push(`${channel} ${content}: ${matching.join(" ")}`);
	});
	for (const name of names) await copies.subscribe(name);
	return {
		redis,
		got,
		copies,
		/** Copies that arrive in one piece */
		async arrive(...list: Copy[]) {
			for (const [name, content = "1", channel = "orders.created"] of list) {
				copies.add(name, channel, Buffer.from(content));
			}
			await nextTurn();
		},
		async answer(error?: Error) {
			const ping = redis.pings.shift();
			if (error) ping?.reject(error);
			else ping?.resolve("PONG");
			await nextTurn();
		},
	};
}

const both = "orders.created 1: orders.* *";

describe("PatternCopies", () => {
	it("equal messages in one piece stay two", async () => {
		const { arrive, got, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"], ["orders.*"], ["*"], ["orders.*"]);
		expect(got).toEqual([both, both]);
		// The first one ended with the second one, and that told how many copies there are
		expect(redis.asked).toBe(0);
	});

	it("equal messages stay two when Redis changes the order of its patterns", async () => {
		const { arrive, got } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"], ["orders.*"], ["orders.*"], ["*"]);
		expect(got).toEqual([both, both]);
	});

	it("waits for the answer to PING when the copies arrive in two pieces", async () => {
		const { arrive, answer, got, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"]);
		expect(redis.asked).toBe(1);
		await arrive(["orders.*"]);
		expect(got).toEqual([]);
		await answer();
		expect(got).toEqual([both]);
		expect(redis.asked).toBe(1);
	});

	it("an answer for one message does not end the next one", async () => {
		const { arrive, answer, got, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"]);
		await arrive(["orders.*"], ["*"]);
		expect(got).toEqual([both]);
		// The question of the first one
		await answer();
		expect(got).toEqual([both]);
		await arrive(["orders.*"]);
		expect(got).toEqual([both, both]);
		expect(redis.asked).toBe(2);
	});

	it("asks once for a channel, and not again while the subscriptions stay the same", async () => {
		const { arrive, answer, got, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"], ["orders.*"]);
		await answer();
		for (let i = 0; i < 100; i++) await arrive(["*"], ["orders.*"]);
		expect(got).toEqual(Array(101).fill(both));
		expect(redis.asked).toBe(1);
	});

	it("asks at most once for all that arrives in one piece", async () => {
		const { arrive, answer, got, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(...Array.from({ length: 1000 }, (_, i): Copy => ["*", "1", `channel ${i}`]));
		expect(got).toHaveLength(999);
		expect(redis.asked).toBe(1);
		await answer();
		expect(got).toHaveLength(1000);
	});

	it.each([
		{ what: "the only name", names: ["orders.*"], matching: ["orders.*"] },
		{ what: "all names", names: ["orders.*", "orders.created"], matching: ["orders.created", "orders.*"] },
		{ what: "names without wildcards", names: ["orders.*", "orders.shipped", "users"], matching: ["orders.*"] },
	])("does not ask when no other name can match: $what", async ({ names, matching }) => {
		const { arrive, got, redis } = await subscribed(...names);
		await arrive(...matching.map((name): Copy => [name]));
		expect(got).toHaveLength(1);
		expect(redis.asked).toBe(0);
	});

	it.each([
		"orders.create?",
		"orders.create[d]",
		"orders.create\\d",
		"*",
		"orders.created",
	])("asks when %s can match", async (name) => {
		const { arrive, answer, got } = await subscribed("orders.*", name);
		await arrive(["orders.*"]);
		expect(got).toEqual([]);
		await answer();
		expect(got).toEqual(["orders.created 1: orders.*"]);
	});

	it("messages that differ in the channel or the content are two", async () => {
		const { arrive, answer, got } = await subscribed("a*", "?*", "x*");
		await arrive(["a*", "1", "a*"], ["?*", "1", "?*"], ["a*", "2", "a*"], ["?*", "3", "a*"]);
		await answer();
		expect(got).toEqual(["a* 1: a*", "?* 1: ?*", "a* 2: a*", "a* 3: ?*"]);
	});

	it("names come in the order of subscribe()", async () => {
		const { arrive, got } = await subscribed("c*", "*", "b*", "channel");
		await arrive(["channel", "1", "channel"], ["*", "1", "channel"], ["c*", "1", "channel"], ["*", "2", "channel"]);
		expect(got).toEqual(["channel 1: c* * channel"]);
	});

	it("counts the copies again after subscribe() and unsubscribe()", async () => {
		const { arrive, answer, got, copies, redis } = await subscribed("orders.*", "users.*");
		await arrive(["orders.*"]);
		await answer();
		await copies.subscribe("*");
		await arrive(["orders.*"]);
		expect(got).toHaveLength(1);
		await arrive(["*"]);
		await answer();
		await copies.unsubscribe("*");
		await arrive(["orders.*"]);
		await answer();
		expect(got).toEqual(["orders.created 1: orders.*", both, "orders.created 1: orders.*"]);
		expect(redis.asked).toBe(3);
	});

	it("does not count while subscribe() has no answer", async () => {
		const { arrive, answer, got, copies, redis } = await subscribed("orders.*", "users.*");
		redis.isFast = false;
		const change = copies.subscribe("*");
		// Sent before the subscription
		await arrive(["orders.*"]);
		await answer();
		redis.changes[0].resolve(1);
		await change;
		// Sent after it, in two pieces
		await arrive(["orders.*"]);
		await arrive(["*"]);
		await answer();
		expect(got).toEqual(["orders.created 1: orders.*", both]);
	});

	it.each([
		"subscribe",
		"unsubscribe",
	] as const)("%s() without an answer: the name may already match, or still", async (method) => {
		const { arrive, answer, got, copies, redis } = await subscribed(
			"orders.*",
			...(method === "subscribe" ? [] : ["*"])
		);
		redis.isFast = false;
		const change = copies[method]("*");
		await arrive(["orders.*"]);
		await arrive(["*"]);
		await answer();
		redis.changes[0].resolve(1);
		await change;
		expect(got).toEqual([both]);
	});

	it("another content is another message, also when the subscriptions changed between them", async () => {
		const { arrive, answer, got, copies } = await subscribed("orders.*", "users.*");
		const change = copies.subscribe("*");
		await arrive(["orders.*", "1"], ["*", "2"], ["orders.*", "2"]);
		await answer();
		await change;
		expect(got).toEqual(["orders.created 1: orders.*", "orders.created 2: orders.* *"]);
	});

	it("F3: a copy for a name that was subscribed after the message began is another message", async () => {
		const { arrive, copies, got } = await subscribed("orders.*", "users.*", "*");
		await arrive(["orders.*"]);
		await copies.unsubscribe("orders.*");
		await copies.subscribe("?rders.created");
		// Equal, and the answer to PING is not there yet
		await arrive(["?rders.created"]);
		expect(got).toEqual(["orders.created 1: orders.*"]);
	});

	it("F3: also when the name was unsubscribed and subscribed again meanwhile", async () => {
		const { arrive, copies, got, redis } = await subscribed("orders.*", "users.*", "*");
		redis.isFast = false;
		const ended = copies.unsubscribe("orders.*");
		await arrive(["*"]);
		redis.changes.shift()?.resolve(1);
		await ended;
		redis.isFast = true;
		await copies.subscribe("orders.*");
		await arrive(["orders.*"]);
		expect(got).toEqual(["orders.created 1: *"]);
	});

	it("F3: a second subscribe() for the same name does not part a message", async () => {
		const { arrive, copies, got } = await subscribed("orders.*", "users.*", "*");
		await arrive(["orders.*"]);
		await copies.subscribe("*");
		await arrive(["*"]);
		await arrive(["users.*", "2", "users.created"]);
		expect(got).toEqual(["orders.created 1: orders.* *"]);
	});

	it("does not count a message that began before subscribe()", async () => {
		const { arrive, answer, got, copies } = await subscribed("orders.*", "users.*");
		await arrive(["orders.*"]);
		await copies.subscribe("*");
		await answer();
		await arrive(["orders.*"]);
		await arrive(["*"]);
		await answer();
		expect(got).toEqual(["orders.created 1: orders.*", both]);
	});

	it("never counts again after a subscribe() that failed, because Redis may still do it", async () => {
		const { arrive, answer, got, copies, redis } = await subscribed("orders.*", "users.*");
		redis.isFast = false;
		const change = copies.subscribe("*");
		redis.changes[0].reject(new Error("Command timed out"));
		await expect(change).rejects.toThrow("Command timed out");
		await arrive(["orders.*"]);
		await answer();
		await arrive(["orders.*"]);
		await arrive(["*"]);
		await answer();
		expect(got).toEqual(["orders.created 1: orders.*", both]);
	});

	it("a name still counts for a message that arrived before unsubscribe()", async () => {
		const { arrive, answer, got, copies } = await subscribed("orders.*", "*", "users.*");
		await arrive(["orders.*"], ["*"]);
		await copies.unsubscribe("orders.*");
		await answer();
		expect(got).toEqual(["orders.created 1: * orders.*"]);
	});

	it("the end of the connection ends the message, and its copies are not counted", async () => {
		const { arrive, answer, got, copies, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"]);
		redis.status = "reconnecting";
		await copies.disconnected();
		expect(got).toEqual(["orders.created 1: *"]);
		redis.status = "ready";
		await arrive(["*"]);
		// ioredis sends the question of before again
		await answer();
		await arrive(["orders.*"]);
		await answer();
		expect(got).toEqual(["orders.created 1: *", both]);
		await copies.disconnected();
		expect(got).toHaveLength(2);
	});

	it("a refused PING is an answer as well", async () => {
		const { arrive, answer, got } = await subscribed("orders.*", "*", "users.*");
		await arrive(["orders.*"], ["*"]);
		await answer(replyError);
		expect(got).toEqual([both]);
	});

	it("asks again when PING got no answer in time", async () => {
		const { arrive, answer, got, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"]);
		await answer(new Error("Command timed out"));
		expect(got).toEqual([]);
		await expect.poll(() => redis.asked).toBe(2);
		await arrive(["orders.*"]);
		await answer();
		expect(got).toEqual([both]);
	});

	it("does not ask without a connection", async () => {
		const { arrive, answer, got, copies, redis } = await subscribed("orders.*", "*", "users.*");
		await arrive(["*"]);
		redis.status = "close";
		await answer(new Error("Connection is closed."));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(redis.asked).toBe(1);
		await copies.disconnected();
		expect(got).toEqual(["orders.created 1: *"]);
	});
});
