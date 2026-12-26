/**
 * Which hooks get a message, and which schema describes it, when the names of a test case are patterns.
 * The numbers H and S are those of the tables in the design (task 039).
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	type DefaultTopics,
	type IMQAdapter,
	Publisher,
	Subscriber,
	scenario,
	type TestCaseBuilder,
	testCase,
} from "testurio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { modulesOf, ROOT_DIR } from "../docs/snippets";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { type Delivers, PatternQueue } from "../mocks/patternQueue";

const ORDER = { orderId: "1" };
const USER = { name: "a" };
const NEITHER = { id: 1 };
const schemas = { order: z.object({ orderId: z.string() }), user: z.object({ name: z.string() }) };

interface Case {
	delivers: Delivers;
	/** Names of subscribe(). Without them the Subscriber does it for the hooks. */
	subscribe?: string[];
	unsubscribe?: string;
	hooks: string[];
	schema?: Record<string, "order" | "user">;
	send: string;
	payload?: unknown;
	/** The hooks call .validate() */
	validates?: boolean;
}

/** Runs a test case with a hook for each name. Returns the names whose hook got the message, once for each time. */
async function deliver({ delivers, subscribe, unsubscribe, hooks, schema, send, payload = ORDER, validates }: Case) {
	const adapter = new PatternQueue(delivers);
	const subscriber = new Subscriber("sub", {
		adapter,
		autoSubscribe: !subscribe,
		schema: schema && Object.fromEntries(Object.entries(schema).map(([name, kind]) => [name, schemas[kind]])),
	});
	const probe = new Probe("p");
	const got: string[] = [];
	const topics = new Set<string>();
	const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
		testCase("t", (test) => {
			const sub = test.use(subscriber);
			for (const name of hooks) {
				const hook = sub.onMessage(name);
				(validates ? hook.validate() : hook).assert(({ topic }) => {
					got.push(name);
					topics.add(topic);
					return true;
				});
			}
			if (subscribe) sub.subscribe(subscribe);
			if (unsubscribe) sub.unsubscribe(unsubscribe);
			test.use(probe).run("send", () => adapter.send(send, payload));
		})
	);
	const warnings = result.testCases[0].warnings.map(({ message }) => message);
	return { got, topics: [...topics], error: errorOf(result), warnings };
}

describe("Hooks and the names of a test case (T-05)", () => {
	const orders = ["orders.*", "orders.created"];
	const topic = ["orders.created"];

	it.each(["topic", "redis"] as const)("H-01 on %s: a pattern, and a hook for the real topic", async (delivers) => {
		const { got, topics, warnings } = await deliver({
			delivers,
			subscribe: ["orders.*"],
			hooks: ["orders.created"],
			send: "orders.created",
		});
		expect({ got, topics, warnings }).toEqual({ got: ["orders.created"], topics: topic, warnings: [] });
	});

	it.each([
		["topic", orders],
		["topic", orders.toReversed()],
		["redis", orders],
		["redis", orders.toReversed()],
	] as const)("H-02 on %s: subscribed to %j, each hook once", async (delivers, subscribe) => {
		const { got, topics } = await deliver({
			delivers,
			subscribe: [...subscribe],
			hooks: orders,
			send: "orders.created",
		});
		expect({ got: got.toSorted(), topics }).toEqual({ got: orders, topics: topic });
	});

	it("H-03: a message for the pattern only", async () => {
		const found = await deliver({
			delivers: "topic",
			subscribe: ["orders.*"],
			hooks: ["orders.created"],
			send: "orders.shipped",
		});
		expect(found.got).toEqual([]);
		expect(found.warnings).toContain('Subscriber "sub": 1 unexpected message "orders.shipped".');
	});

	it("H-04: a pattern of the hook that nobody subscribed to", async () => {
		const found = await deliver({
			delivers: "topic",
			subscribe: ["orders.#"],
			hooks: ["orders.*"],
			send: "orders.created",
		});
		expect(found.got).toEqual([]);
		expect(found.warnings).toContain('Subscriber "sub": 1 unexpected message "orders.created".');
	});

	const all = ["orders.*", "orders.created", "#"];
	it.each(
		(["topic", "redis"] as const).flatMap((delivers) => [
			{ delivers, hooks: all },
			{ delivers, hooks: all.toReversed() },
			{ delivers, hooks: ["orders.created", "#", "orders.*"] },
		])
	)("H-05 on $delivers: subscribed by the hooks $hooks, each once", async ({ delivers, hooks }) => {
		const { got, topics, warnings } = await deliver({ delivers, hooks, send: "orders.created" });
		expect({ got: got.toSorted(), topics, warnings }).toEqual({ got: all.toSorted(), topics: topic, warnings: [] });
	});

	it.each(["topic", "redis"] as const)("H-06 on %s: unsubscribed from the topic", async (delivers) => {
		const { got } = await deliver({
			delivers,
			subscribe: orders,
			unsubscribe: "orders.created",
			hooks: orders,
			send: "orders.created",
		});
		expect(got).toEqual(["orders.*"]);
	});

	it.each([
		["H-07", "", ["created"]],
		["H-08", "shipped", ["created", "shipped"]],
	])("%s: a fanout exchange, routing key %j", async (_, send, expected) => {
		const { got } = await deliver({
			delivers: "fanout",
			subscribe: ["created"],
			hooks: ["created", "shipped"],
			send,
		});
		expect(got).toEqual(expected);
	});

	it.each([
		["two patterns: twice", ["orders.*", "#"], 2],
		["also the topic: once", ["orders.*", "#", "orders.created"], 1],
	])("H-09: Redis sends a message for %s", async (_, subscribe, times) => {
		const { got } = await deliver({ delivers: "redis", subscribe, hooks: ["orders.created"], send: "orders.created" });
		expect(got).toEqual(Array(times).fill("orders.created"));
	});
});

describe("Schemas of topics and patterns (T-04)", () => {
	const all = ["orders.*", "#"];
	const byTopic = { "orders.created": "order", "#": "user" } as const;
	const byPattern = { "orders.*": "order", "#": "user" } as const;
	const events = { created: "order", users: "user" } as const;
	const REFUSED = "Auto-validation failed: subscribe";

	interface Row extends Pick<Case, "delivers" | "schema" | "send" | "payload"> {
		id: string;
		hooks: string[];
		/** Hooks that get the message without .validate(). None when the automatic check refuses it. */
		passes: string[];
		/** Hooks whose .validate() accepts it */
		valid: string[];
		/** What the test case fails with */
		error?: string;
		validateError?: string;
	}
	const rows: Row[] = [
		{ id: "S-01", delivers: "topic", schema: byTopic, send: "orders.created", hooks: all, passes: all, valid: all },
		{
			id: "S-02",
			delivers: "topic",
			schema: byTopic,
			send: "orders.created",
			payload: USER,
			hooks: all,
			passes: [],
			valid: [],
			error: `${REFUSED} "orders.created" of Subscriber "sub" does not match its schema.\n  orderId:`,
		},
		{
			id: "S-03",
			delivers: "topic",
			schema: byPattern,
			send: "orders.created",
			hooks: all,
			passes: all,
			valid: ["orders.*"],
			validateError: 'message "orders.created" (schema of "#") of Subscriber "sub" does not match its schema.\n  name:',
		},
		{
			id: "S-04",
			delivers: "topic",
			schema: byPattern,
			send: "users",
			payload: USER,
			hooks: all,
			passes: ["#"],
			valid: ["#"],
		},
		{
			id: "S-05",
			delivers: "topic",
			schema: byPattern,
			send: "orders.created",
			payload: NEITHER,
			hooks: all,
			passes: [],
			valid: [],
			error: `${REFUSED} "orders.created" of Subscriber "sub" does not match its schema.\n  schema of "`,
		},
		{
			id: "S-06",
			delivers: "fanout",
			schema: events,
			send: "",
			payload: USER,
			hooks: ["created", "users"],
			passes: ["created", "users"],
			valid: ["users"],
			validateError: 'message (schema of "created") of Subscriber "sub" does not match its schema.\n  orderId:',
		},
		{
			id: "S-07",
			delivers: "fanout",
			schema: events,
			send: "users",
			hooks: ["created", "users"],
			passes: [],
			valid: [],
			error: `${REFUSED} "users" of Subscriber "sub" does not match its schema.\n  name:`,
		},
		{
			id: "S-08",
			delivers: "topic",
			schema: { "orders.*": "order" },
			send: "orders.created",
			hooks: all,
			passes: all,
			valid: all,
		},
		{
			id: "S-09",
			delivers: "topic",
			schema: { users: "user" },
			send: "orders.created",
			hooks: all,
			passes: all,
			valid: [],
			validateError: 'No schema registered for message "orders.created" of Subscriber "sub"',
		},
	];

	/** Redis sends a message once for each name, so a second schema cannot accept what the first one refuses */
	const onRedis: Record<string, Partial<Row>> = {
		"S-03": {
			passes: ["orders.*"],
			error: `${REFUSED} "orders.created" (schema of "#") of Subscriber "sub" does not match its schema.\n  name:`,
			validateError: undefined,
		},
		"S-05": { error: `${REFUSED} "orders.created" (schema of "` },
		"S-08": { valid: ["orders.*"], validateError: 'No schema registered for message "orders.created"' },
	};
	const redisRows = rows
		.filter(({ delivers }) => delivers === "topic")
		.map((row): Row => ({ ...row, delivers: "redis", ...onRedis[row.id] }));

	/** Both orders of subscribe() */
	const cases = [...rows, ...redisRows].flatMap((row) => [
		{ ...row, order: "declared", subscribe: row.hooks },
		{ ...row, order: "reversed", subscribe: row.hooks.toReversed() },
	]);

	it.each(cases)("$id on $delivers, $order: the automatic check", async ({ passes, error = "", valid: _, ...row }) => {
		const { got, error: text } = await deliver(row);
		expect(got.toSorted()).toEqual(passes.toSorted());
		expect(text).toContain(error);
		expect(text === "").toBe(error === "");
	});

	it.each(cases)("$id on $delivers, $order: validate() in the hooks", async ({
		valid,
		error = "",
		validateError = error,
		...row
	}) => {
		const { got, error: text } = await deliver({ ...row, validates: true });
		expect(got.toSorted()).toEqual(valid.toSorted());
		expect(text).toContain(validateError);
		expect(text === "").toBe(validateError === "");
	});

	it("S-06: a payload that no schema accepts is not refused on a fanout exchange", async () => {
		const { got, error } = await deliver({
			delivers: "fanout",
			schema: events,
			send: "",
			payload: NEITHER,
			hooks: ["created", "users"],
		});
		expect({ got, error }).toEqual({ got: ["created", "users"], error: "" });
	});

	it("S-05: the text lists every schema with its reasons", async () => {
		const { error } = await deliver({
			delivers: "topic",
			hooks: all,
			schema: byPattern,
			send: "orders.created",
			payload: NEITHER,
		});
		expect(error).toMatch(
			/\n {2}schema of "orders\.\*": orderId: .+, schema of "#": name: .+\n {2}Received: \{\s+"id": 1/
		);
	});

	it("names the pattern whose schema refused the message, and keeps the topic in the details", async () => {
		const { failure } = await waitFor({
			schema: { "orders.*": schemas.order },
			run: (test, sub, send) => {
				send("orders.created", NEITHER);
				test.use(sub).waitMessage("orders.*").timeout(5000);
			},
		});
		expect(errorText(failure)).toContain(
			'subscribe "orders.created" (schema of "orders.*") of Subscriber "sub" does not match its schema.'
		);
		expect(failure?.error).toMatchObject({ operationId: "orders.created", details: { operation: "orders.created" } });
	});

	it("a pattern without a schema leaves the check to the others, and a schema may have the name of a built-in", async () => {
		const { got, error: text } = await deliver({
			delivers: "topic",
			hooks: ["constructor.*", "#"],
			schema: { "#": "order" },
			send: "constructor.toString",
		});
		expect({ got, text }).toEqual({ got: ["constructor.*", "#"], text: "" });
	});

	it("validate() of a wait for several names takes the first schema that accepts, and its result", async () => {
		const seen: unknown[] = [];
		const { failure } = await waitFor({
			schema: { "orders.*": schemas.user, "#": schemas.order.extend({ note: z.string().default("none") }) },
			run: (test, sub, send) => {
				send("orders.created", ORDER);
				const wait = test.use(sub).waitMessageFrom(["orders.*", "#"]).validate();
				wait.assert(({ payload }) => seen.push(payload));
			},
		});
		expect(failure).toBeUndefined();
		expect(seen).toEqual([{ ...ORDER, note: "none" }]);
	});
});

type Schema = Record<string, z.ZodType>;
type Send = (topic: string, payload: unknown) => void;

/** Runs a test case that waits. The names of its hooks are subscribed unless it does so itself. */
async function waitFor(options: {
	delivers?: Delivers;
	autoSubscribe?: boolean;
	schema?: Schema;
	run: (test: TestCaseBuilder, sub: Subscriber<DefaultTopics, PatternQueue>, send: Send, adapter: PatternQueue) => void;
}) {
	const adapter = new PatternQueue(options.delivers ?? "topic");
	const { autoSubscribe, schema } = options;
	const subscriber: Subscriber<DefaultTopics, PatternQueue> = new Subscriber("sub", { adapter, autoSubscribe, schema });
	const probe = new Probe("p");
	const started = performance.now();
	const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
		testCase("t", (test) =>
			options.run(
				test,
				subscriber,
				(topic, payload) => test.use(probe).run(`send ${topic}`, () => adapter.send(topic, payload)),
				adapter
			)
		)
	);
	const { failure, warnings } = result.testCases[0];
	return { adapter, result, failure, warnings, ms: performance.now() - started };
}

const errorText = (failure: { error?: unknown } | undefined) => String(Object(failure?.error).message);

describe("Waits and what they tell (T-05)", () => {
	it("each message is for one wait step, and it is told which one took it", async () => {
		const { failure } = await waitFor({
			run: (test, sub, send) => {
				send("orders.created", ORDER);
				test.use(sub).waitMessage("orders.*");
				test.use(sub).waitMessage("orders.created").timeout(50);
			},
		});
		expect(failure?.step).toBe(3);
		expect(errorText(failure)).toContain('Arrived instead: "orders.created" (1)');
		expect(errorText(failure)).toContain('Nearest hook: waitMessage("orders.*") in step 2 took it');
	});

	it("a wait for a pattern and the topic itself takes a message once", async () => {
		const { failure } = await waitFor({
			run: (test, sub, send) => {
				send("orders.created", ORDER);
				for (let i = 0; i < 2; i++) test.use(sub).waitMessageFrom(["orders.*", "orders.created"]).timeout(50);
			},
		});
		expect(failure).toMatchObject({ code: "ERR_WAIT_TIMEOUT", step: 3 });
	});

	it("a refused message fails the wait at once", async () => {
		const { failure, adapter, ms } = await waitFor({
			schema: { "orders.*": schemas.order },
			run: (test, sub, send) => {
				send("orders.created", NEITHER);
				test.use(sub).waitMessage("orders.*").timeout(5000);
			},
		});
		expect(failure).toMatchObject({ code: "ERR_VALIDATION", step: 2 });
		expect(ms).toBeLessThan(1000);
		expect(adapter.answers).toEqual([false]);
	});

	it.each([
		["orders.*", undefined],
		["orders.created", ["orders.*"]],
	])("a matcher refuses the message of a wait for %s, subscribed to %j", async (name, subscribe) => {
		const { failure } = await waitFor({
			autoSubscribe: !subscribe,
			run: (test, sub, send) => {
				if (subscribe) test.use(sub).subscribe(subscribe);
				send("orders.created", NEITHER);
				test
					.use(sub)
					.waitMessage(name, { matcher: () => false })
					.timeout(50);
			},
		});
		expect(errorText(failure).replaceAll(/\s+/g, " ")).toContain(
			`Timeout after 50ms: Subscriber "sub" waited for message "${name}". Arrived instead: "orders.created" (1), the first was { "id": 1 } Nearest hook: waitMessage("${name}") itself, but its matcher did not accept it`
		);
	});

	it.each([
		[["orders.#"], 'subscribe("orders.*"). The test case has subscribed only to "orders.#".', '"orders.created" (1)'],
		[
			["orders.#", "users"],
			'subscribe("orders.*"). The test case has subscribed only to "orders.#", "users".',
			'"orders.created" (1)',
		],
		[[], 'subscribe("orders.*"). The test case has subscribed to nothing.', "nothing"],
	])("a wait for a name that nobody subscribed to, subscribed to %j", async (names, fix, arrived) => {
		const { failure } = await waitFor({
			autoSubscribe: false,
			run: (test, sub, send) => {
				if (names.length > 0) test.use(sub).subscribe(names);
				send("orders.created", ORDER);
				test.use(sub).waitMessage("orders.*").timeout(50);
			},
		});
		expect(errorText(failure)).toMatch(/^Timeout after 50ms: Subscriber "sub" waited for message "orders\.\*"\.\n/);
		expect(errorText(failure)).toContain(`\n  Arrived instead: ${arrived}\n  Fix: ${fix}`);
	});

	it.each<[subscribe: string[], send: string[], arrived: string, fix: string]>([
		[
			["orders.*"],
			[],
			"nothing",
			'subscribed only to "orders.*"; if that does not cover "orders.created", subscribe("orders.created").',
		],
		[
			["orders.*", "users"],
			["orders.shipped"],
			'"orders.shipped" (1)',
			'subscribed only to "orders.*", "users"; if that does not cover "orders.created", subscribe("orders.created").',
		],
	])("F4: a wait for a topic that %j may cover, and %j is sent", async (names, topics, arrived, fix) => {
		const { failure } = await waitFor({
			autoSubscribe: false,
			run: (test, sub, send) => {
				test.use(sub).subscribe(names);
				for (const topic of topics) send(topic, ORDER);
				test.use(sub).waitMessage("orders.created").timeout(20);
			},
		});
		expect(errorText(failure)).toContain(
			`\n  Arrived instead: ${arrived}\n  Fix: check that the other side sends it. The test case has ${fix}`
		);
	});

	it("a wait for a name that is subscribed is not told to subscribe", async () => {
		const { failure } = await waitFor({
			run: (test, sub, send) => {
				send("orders.created", ORDER);
				test.use(sub).waitMessage("users").timeout(20);
			},
		});
		expect(errorText(failure)).not.toContain("subscribe(");
	});

	it("a wait for a name that was unsubscribed is told so", async () => {
		const { failure } = await waitFor({
			autoSubscribe: false,
			run: (test, sub) => {
				test.use(sub).subscribe(["users", "orders.*"]);
				test.use(sub).unsubscribe("orders.*");
				test.use(sub).waitMessage("orders.*").timeout(20);
			},
		});
		expect(errorText(failure)).toContain('subscribe("orders.*"). The test case has subscribed only to "users".');
	});

	it("Redis: a wait knows a message that came first for another pattern", async () => {
		const { failure } = await waitFor({
			delivers: "redis",
			run: (test, sub, send) => {
				test.use(sub).onMessage("#");
				send("orders.created", ORDER);
				test
					.use(sub)
					.waitMessage("orders.*", { matcher: () => false })
					.timeout(20);
			},
		});
		expect(errorText(failure)).toContain('waitMessage("orders.*") itself, but its matcher did not accept it');
	});

	it("names all of them for a wait for several names", async () => {
		const { failure } = await waitFor({
			autoSubscribe: false,
			run: (test, sub) => void test.use(sub).waitMessageFrom(["a", "b"]).timeout(20),
		});
		expect(errorText(failure)).toContain('Fix: subscribe(["a", "b"]). The test case has subscribed to nothing.');
	});

	it("a step behind the wait that publishes the message is still named first", async () => {
		const adapter = new PatternQueue("topic");
		const subscriber = new Subscriber("sub", { adapter, autoSubscribe: false });
		const publisher = new Publisher("pub", { adapter });
		const result = await scenario({ name: "s", components: [subscriber, publisher] }).run(
			testCase("t", (test) => {
				test.use(subscriber).subscribe("orders.*");
				test.use(subscriber).waitMessage("orders.created").timeout(20);
				test.use(publisher).publish("orders.created", ORDER);
			})
		);
		expect(errorOf(result)).toContain('move waitMessage("orders.created") behind step 3 publish("orders.created")');
	});

	it("a secret of a message is not in the error of a wait or of a schema", async () => {
		const secret = { password: "s3cret-word", id: 1 };
		const { failure } = await waitFor({
			run: (test, sub, send) => {
				send("orders.created", secret);
				test
					.use(sub)
					.waitMessage("orders.*", { matcher: () => false })
					.timeout(50);
			},
		});
		const refused = await waitFor({
			schema: { "orders.*": schemas.order },
			run: (test, sub, send) => {
				send("orders.created", secret);
				test.use(sub).waitMessage("orders.*").timeout(5000);
			},
		});
		expect(errorText(failure)).toContain('"password": "***"');
		expect(errorText(refused.failure)).toContain("does not match its schema");
		for (const { error } of [failure, refused.failure].map(Object)) {
			expect(errorText({ error }) + JSON.stringify(error.details)).not.toContain("s3cret");
		}
	});

	it("a message without a hook is counted, by its real topic", async () => {
		const { warnings } = await waitFor({
			autoSubscribe: false,
			run: (test, sub, send) => {
				test.use(sub).subscribe(["orders.*", "#"]);
				send("orders.created", ORDER);
				send("orders.created", ORDER);
				send("users", USER);
			},
		});
		expect(warnings.map(({ code, message }) => [code, message])).toEqual([
			["WARN_UNEXPECTED_MESSAGE", 'Subscriber "sub": 2 unexpected message "orders.created".'],
			["WARN_UNEXPECTED_MESSAGE", 'Subscriber "sub": 1 unexpected message "users".'],
		]);
	});

	it.each([
		"orders.created",
		"orders.*",
	])("a late message after unsubscribe() from %s reaches no hook and is counted", async (name) => {
		const seen: unknown[] = [];
		const probe = new Probe("late");
		const adapter = new PatternQueue("topic");
		const subscriber = new Subscriber("sub", { adapter, autoSubscribe: false });
		const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
			testCase("t", (test) => {
				test.use(subscriber).subscribe(name);
				test
					.use(subscriber)
					.onMessage("orders.created")
					.assert((message) => seen.push(message));
				test.use(subscriber).unsubscribe();
				test.use(probe).run("send", () => adapter.sendLate("orders.created", ORDER));
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual([]);
		expect(result.testCases[0].warnings.map(({ message }) => message)).toContain(
			'Subscriber "sub": 1 unexpected message "orders.created".'
		);
	});

	it("Redis: two waits with overlapping names may share a message, because it comes twice", async () => {
		const { failure } = await waitFor({
			delivers: "redis",
			run: (test, sub, send) => {
				send("orders.created", ORDER);
				test.use(sub).waitMessage("orders.*").timeout(50);
				test.use(sub).waitMessage("orders.created").timeout(50);
			},
		});
		expect(failure).toBeUndefined();
	});

	it("two test cases with other patterns get their own messages only", async () => {
		const adapter = new PatternQueue("topic");
		const subscriber = new Subscriber("sub", { adapter });
		const probe = new Probe("p");
		const got: string[][] = [[], []];
		const both = Promise.withResolvers<void>();
		let ready = 0;
		const cases = ["orders.*", "users.*"].map((name, index) =>
			testCase(name, (test) => {
				test
					.use(subscriber)
					.onMessage(name)
					.assert(({ topic }) => got[index].push(topic));
				test.use(probe).run("both are subscribed", () => (++ready === 2 ? both.resolve() : both.promise));
				test.use(probe).run("send", () => adapter.send(`${name.slice(0, -1)}created`, ORDER));
				test.use(probe).run("wait for the other one", () => expect.poll(() => got.flat()).toHaveLength(2));
			})
		);
		const result = await scenario({ name: "s", components: [subscriber, probe] }).run(...cases);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(got).toEqual([["orders.created"], ["users.created"]]);
		expect(result.testCases.flatMap(({ warnings }) => warnings)).toEqual([]);
	});
});

describe("Adapters of users (T-06)", () => {
	/** Publishes one message and two in a batch. Returns the payloads that a hook and a wait got. */
	async function exchange(adapter: IMQAdapter<{ topic: string; payload: unknown }, undefined, { payload: unknown }>) {
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const [hook, wait]: unknown[][] = [[], []];
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				const sub = test.use(subscriber);
				sub.onMessage("orders").assert(({ topic, payload }) => hook.push([topic, payload]));
				test.use(publisher).publish("orders", { n: 1 });
				test.use(publisher).publishBatch("orders", [{ payload: { n: 2 } }, { payload: { n: 3 } }]);
				test.use(publisher).publish("others", { n: 4 });
				for (let i = 0; i < 3; i++) {
					sub
						.waitMessage("orders")
						.timeout(500)
						.assert(({ topic, payload }) => wait.push([topic, payload]));
				}
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		return { hook, wait };
	}
	const expected = [1, 2, 3].map((n) => ["orders", { n }]);

	it("an adapter that passes two arguments to the handler works as in 0.9", async () => {
		expect(await exchange(new PatternQueue("0.9"))).toEqual({ hook: expected, wait: expected });
	});

	it.each<[subscribe: string[], topic: string, names: string]>([
		[["orders.*"], "orders.created", '"orders.*"'],
		[["users", "orders.#"], "orders.created", '"users", "orders.#"'],
	])("F3: an adapter around another one that keeps the names of %j for itself fails the test", async (...row) => {
		const [names, topic, listed] = row;
		const adapter = new PatternQueue("wrapper");
		const subscriber = new Subscriber("sub", { adapter });
		const probe = new Probe("p");
		const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
			testCase("t", (test) => {
				for (const name of names) test.use(subscriber).onMessage(name);
				test.use(probe).run("send", () => adapter.send(topic, ORDER));
			})
		);
		expect(result.passed).toBe(false);
		expect(errorOf(result)).toContain(
			`handler() of the adapter of Subscriber "sub": argument "subscriptions" must be the names whose subscription "${topic}" came for, received undefined.\n  Fix: the adapter has to pass on all three arguments of the handler of onMessage(). The test case has subscribed to ${listed}.`
		);
		expect(adapter.answers).toEqual([false]);
	});

	it.each([
		[["orders.created"], "orders.created"],
		[["orders.*", "orders.created"], "orders.created"],
	])("F3: with two arguments the exact names of %j work", async (names, topic) => {
		const adapter = new PatternQueue("wrapper");
		const subscriber = new Subscriber("sub", { adapter });
		const probe = new Probe("p");
		const seen: string[] = [];
		const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
			testCase("t", (test) => {
				for (const name of names) {
					test
						.use(subscriber)
						.onMessage(name)
						.assert(() => seen.push(name));
				}
				test.use(probe).run("send", () => adapter.send(topic, ORDER));
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual(["orders.created"]);
	});

	it("the adapter of the documentation sends the payload of an entry, not the entry", async () => {
		const modules = modulesOf("docs-site/advanced/custom-adapter.md");
		const page = modules.find(({ code }) => code.includes("class MemoryQueueAdapter"));
		await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
		const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-adapter-"));
		try {
			for (const { name, source } of modules) await writeFile(path.join(directory, `${name}.ts`), source);
			const { MemoryQueueAdapter } = await import(path.join(directory, `${page?.name}.ts`));
			expect(await exchange(new MemoryQueueAdapter())).toEqual({ hook: expected, wait: expected });
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});
