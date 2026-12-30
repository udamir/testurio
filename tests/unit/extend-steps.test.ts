/**
 * The steps of a component of testurio/extend: what `make` gives, what `emit()` returns, the part that each test
 * case has for itself, and what JavaScript can do wrong.
 */

import inspector from "node:inspector";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import { HttpProtocol, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { defineComponent, event, moduleError, type Outcome, type StepMaker, timeLimit } from "testurio/extend";
import { describe, expect, it, vi } from "vitest";
import { runCase, runCases } from "../helpers/run-case";
import { kitServer } from "../kit/server";

const names = ({ steps }: { steps: Array<{ description?: string }> }) => steps.map(({ description }) => description);

function thrownBy(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	return undefined;
}

interface Told {
	text: string;
}

describe("T-22: make", () => {
	it("T-22: check() counts as a check of its test case, action() does not", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ go: () => make.action("go", () => {}), see: () => make.check("see", () => {}) }),
		});
		let counted: boolean[] = [];

		const result = await runCase([box], (test) => {
			test.use(box).go();
			test.use(box).see();
			counted = test.getSteps().map(({ checks }) => checks === true);
		});

		expect(result.error).toBeUndefined();
		expect(counted).toEqual([false, true]);
		expect(names(result)).toEqual(["go go", "see see"]);
	});

	const dialog = event<number, string>("dialog");
	const dialogs = () =>
		defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				onAny: () => make.on(dialog, { methods: ({ answer }) => ({ reply: answer }) }),
				waitAny: () => make.wait(dialog),
				ask: () =>
					make.action(async ({ emit }) => {
						await emit(dialog.of("n"), 1);
					}),
				say: () =>
					make.action(async ({ emit }) => {
						await emit(dialog, 1);
					}),
			}),
		});
	const why = 'Arrived instead: dialog "n" (1). ';

	it("T-22: a hook on an event without a name is told why it got none of the named messages", async () => {
		const box = dialogs();

		const result = await runCase([box], (test) => {
			test
				.use(box)
				.onAny()
				.reply(() => "yes");
			test.use(box).ask();
		});

		expect(result.warnings.map(({ code }) => code)).toEqual(["WARN_UNUSED_HOOK"]);
		expect(result.warnings[0].message).toContain(`${why}onAny() gets "dialog" only when it has no name, see of()`);
	});

	it("T-22: a wait on such an event is told the same", async () => {
		const box = dialogs();

		const result = await runCase([box], (test) => {
			test.use(box).ask();
			test.use(box).waitAny().timeout(50);
		});

		expect(result.failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(result.error).toContain(`${why}waitAny() gets "dialog" only when it has no name, see of()`);
	});

	it("T-22: the wait gets a message that was emitted without a name", async () => {
		const box = dialogs();

		const result = await runCase([box], (test) => {
			test.use(box).ask();
			test.use(box).say();
			test.use(box).waitAny().timeout(2000);
		});

		expect(result.error).toBeUndefined();
	});

	it("T-22: two event() with one text in a component are an error, not a wait that hangs", async () => {
		const [first, second] = [event<number>("tick"), event<number>("tick")];
		const clock = defineComponent({
			kind: "Clock",
			name: "clock",
			steps: (make) => ({
				tick: () =>
					make.action(({ emit, fail }) => {
						emit(first, 1).catch(fail);
					}),
				waitTick: () => make.wait(second),
				onTick: () => make.on(first),
			}),
		});

		const emitted = await runCase([clock], (test) => {
			test.use(clock).tick();
			test.use(clock).waitTick().timeout(50);
		});
		const made = await runCase([clock], (test) => {
			test.use(clock).onTick();
			test.use(clock).waitTick();
		});

		expect(emitted.error).toContain('has two events "tick"');
		expect(made.failure?.code).toBe("ERR_EVENT_TWICE");
	});

	it("T-22: event() in steps() is a second event for the next test case", async () => {
		const clock = defineComponent({
			kind: "Clock",
			name: "clock",
			steps: (make) => {
				const tick = event<number>("tick");
				return {
					tick: () =>
						make.action(async ({ emit }) => {
							await emit(tick, 1);
						}),
					waitTick: () => make.wait(tick),
				};
			},
		});
		const ticks = (test: TestCaseBuilder) => {
			test.use(clock).tick();
			test.use(clock).waitTick().timeout(2000);
		};

		const { testCases } = await runCases([clock], { one: ticks, two: ticks });

		expect(testCases.map(({ failure }) => failure?.code)).toContain("ERR_EVENT_TWICE");
	});

	it("T-22: a step outside of a method of steps() is an error", async () => {
		const early = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => {
				make.action("early", () => {});
				return { go: () => {} };
			},
		});

		const result = await runCase([early], (test) => test.use(early).go());

		expect(result.status).toBe("broken");
		expect(result.error).toContain("made outside of such a method");
	});

	it("T-22: a chain that is an instance of a class is an error, not a step without a name", async () => {
		class Deep {
			constructor(private readonly go: () => void) {}
			run() {
				this.go();
			}
		}
		const deep = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ part: () => new Deep(() => make.action("x", () => {})) }),
		});

		const result = await runCase([deep], (test) => test.use(deep).part().run());

		expect(result.status).toBe("broken");
		expect(result.error).toContain("return plain objects");
	});

	it("T-22: steps() may return an instance of a class, whose method names are the names of the steps", async () => {
		class Steps {
			constructor(private readonly make: (name: string) => void) {}
			go(name: string): this {
				this.make(name);
				return this;
			}
		}
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) =>
				new Steps((name) => {
					make.action(name, () => {
						if (name === "c") throw new Error("stuck");
					});
				}),
		});

		const result = await runCase([box], (test) => test.use(box).go("a").go("b").go("c"));

		expect(names(result)).toEqual(["go a", "go b", "go c"]);
		expect(result.error).toContain('go("c")');
	});

	it("T-22: a recorder that answers every name gives each step the name that was called", async () => {
		const done: string[] = [];
		const any = defineComponent({
			kind: "Any",
			name: "any",
			steps: (make) => {
				interface Calls {
					click(target: string): Calls;
					hover(target: string): Calls;
				}
				const calls: Calls = new Proxy<Calls>(
					{ click: () => calls, hover: () => calls },
					{
						get: (_, method) => (target: string) => {
							make.action(target, () => {
								done.push(`${String(method)} ${target}`);
							});
							return calls;
						},
					}
				);
				return calls;
			},
		});

		const result = await runCase([any], (test) => test.use(any).hover("a").click("b"));

		expect(result.error).toBeUndefined();
		expect(names(result)).toEqual(["hover a", "click b"]);
		expect(done).toEqual(["hover a", "click b"]);
	});

	it("T-22: steps may be frozen, also the objects inside", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) =>
				Object.freeze({
					go: (name: string) => make.action(name, () => {}),
					list: Object.freeze({ first: () => make.action("first", () => {}) }),
				}),
		});

		const result = await runCase([box], (test) => {
			test.use(box).go("x");
			test.use(box).list.first();
		});

		expect(result.error).toBeUndefined();
		expect(names(result)).toEqual(["go x", "first first"]);
	});
});

describe("T-22: what JavaScript can do wrong", () => {
	const steps = () => ({});

	it.each<[string, object, string]>([
		["no steps", { kind: "K", name: "k" }, '"steps"'],
		["no name", { kind: "K", steps }, '"name"'],
		["a role that nobody knows", { kind: "K", name: "k", steps, role: "serverr" }, '"role"'],
		["a mistyped option", { kind: "K", name: "k", steps, lifetme: "run" }, 'did you mean "lifetime"'],
		["a stop that is no function", { kind: "K", name: "k", steps, stop: 5 }, '"stop"'],
	])("T-22: defineComponent() refuses a definition with %s", (_, definition, part) => {
		const error = thrownBy(() => Reflect.apply(defineComponent, undefined, [definition]));

		expect(error).toMatchObject({ code: "ERR_INVALID_OPTION", message: expect.stringContaining(part) });
	});

	it.each(["name", "kind"])('T-22: expose with a "%s", which a component has already', (taken) => {
		const definition = { kind: "K", name: "k", steps, expose: () => ({ [taken]: "other" }) };

		const error = thrownBy(() => Reflect.apply(defineComponent, undefined, [definition]));

		expect(error).toMatchObject({ code: "ERR_INVALID_OPTION", message: expect.stringContaining(`"${taken}"`) });
	});

	it.each(["on", "wait"] as const)("T-22: %s() of something that event() has not made", async (method) => {
		const js = defineComponent({
			kind: "Js",
			name: "js",
			steps: (make) => ({
				go: () => {
					Reflect.apply(make[method], undefined, ["line"]);
				},
			}),
		});

		const result = await runCase([js], (test) => test.use(js).go());

		expect(result.failure?.code).toBe("ERR_INVALID_ARGUMENT");
		expect(result.error).toContain(`${method}() of Js "js": argument "event" must be what event() returns`);
	});

	it("T-22: steps() that returns no object", async () => {
		const none = defineComponent({ kind: "None", name: "none", steps: () => undefined });

		const result = await runCase([none], (test) => {
			test.use(none);
		});

		expect(result.failure?.code).toBe("ERR_INVALID_OPTION");
		expect(result.error).toContain("a function that returns an object with the steps");
	});

	const ping = event<string, string>("ping");
	const loose = defineComponent({
		kind: "Loose",
		name: "loose",
		steps: (make) => ({
			act: (method: "action" | "check" | "call") => {
				Reflect.apply(make[method], undefined, ["x", 5]);
			},
			onPing: () =>
				make.on(ping, {
					methods: ({ answer }) => ({
						reply: () => {
							Reflect.apply(answer, undefined, ["pong"]);
						},
					}),
				}),
		}),
	});

	it.each<[string, string, (test: TestCaseBuilder) => void]>([
		["action", "run", (test) => test.use(loose).act("action")],
		["check", "run", (test) => test.use(loose).act("check")],
		["call", "run", (test) => test.use(loose).act("call")],
		["reply", "answer", (test) => test.use(loose).onPing().reply()],
	])("T-22: %s() with something else in place of a function", async (method, argument, build) => {
		const result = await runCase([loose], build);

		expect(result.failure?.code).toBe("ERR_INVALID_ARGUMENT");
		expect(result.error).toContain(`${method}() of Loose "loose": argument "${argument}" must be a function`);
	});

	it("T-22: a property of the component before its start", () => {
		const early = kitServer("early", { protocol: new HttpProtocol(), listenAddress: { host: "127.0.0.1", port: 0 } });

		const error = thrownBy(() => early.address);

		expect(error).toMatchObject({
			code: "ERR_NOT_STARTED",
			message: expect.stringContaining('Server "early" is not started'),
		});
	});
});

describe("T-22: what emit() returns", () => {
	const said = event<Told, string>("said");
	const box = (role: "resource" | "server" | "proxy" | "client") => {
		const outcomes: Array<Outcome<Told, string>> = [];
		const methods = ({ answer }: { answer(make: (message: Told) => string): void }) => ({ reply: answer });
		const module = defineComponent({
			kind: "Box",
			name: "box",
			role,
			steps: (make) => ({
				say: (message: string) =>
					make.action(message, async ({ emit }) => {
						outcomes.push(await emit(said, { text: message }));
					}),
				onSaid: () => make.on(said, { methods }),
				waitSaid: () => make.wait(said, { methods }),
			}),
		});
		return { module, outcomes };
	};
	type Chain = ReturnType<NonNullable<ReturnType<typeof box>["module"]["~testurio"]["steps"]>["onSaid"]>;

	/** A schema that gives more than it gets */
	const parsed = { parse: (value: Told): Told => ({ text: `${value.text} parsed` }) };
	const pass = (text: string): Outcome<Told, string> => ({
		kind: "pass",
		message: { text },
		isTaken: true,
		hasFailed: false,
	});

	const cases: Array<[string, (chain: Chain) => void, Outcome<Told, string>]> = [
		["assert() only checks", (chain) => chain.assert("is a", ({ text }) => text === "a"), pass("a")],
		[
			"transform() changes the message",
			(chain) => chain.transform(({ text }) => ({ text: `${text}!` })).assert("changed", ({ text }) => text === "a!"),
			pass("a!"),
		],
		[
			"transform() may do it later",
			(chain) =>
				chain.transform(async ({ text }) => {
					await setImmediate();
					return { text: `${text}?` };
				}),
			pass("a?"),
		],
		[
			"what a schema returns does not go on",
			(chain) => chain.validate(parsed).transform((message) => message),
			pass("a"),
		],
		["drop() ends the message", (chain) => chain.drop(), { kind: "drop", hasFailed: false }],
		[
			"a method of the module answers",
			(chain) => chain.transform(({ text }) => ({ text: `${text}!` })).reply(({ text }) => `got ${text}`),
			{ kind: "answer", answer: "got a!", hasFailed: false },
		],
	];
	const roles = ["resource", "server", "proxy", "client"] as const;

	it.each(cases)("T-22: %s, in a hook and in a wait, whatever the role", async (_, use, expected) => {
		for (const role of roles) {
			for (const method of ["onSaid", "waitSaid"] as const) {
				const { module, outcomes } = box(role);

				const result = await runCase([module], (test) => {
					const steps = test.use(module);
					if (method === "onSaid") use(steps.onSaid());
					steps.say("a");
					if (method === "waitSaid") use(steps.waitSaid());
				});

				expect(result.error, `${role} ${method}`).toBeUndefined();
				expect(outcomes, `${role} ${method}`).toEqual([expected]);
			}
		}
	});

	it("T-22: without a hook the message goes on and nobody has taken it", async () => {
		const { module, outcomes } = box("client");

		const result = await runCase([module], (test) => test.use(module).say("a"));

		expect(result.error).toBeUndefined();
		expect(outcomes).toEqual([{ kind: "pass", message: { text: "a" }, isTaken: false, hasFailed: false }]);
	});

	it("T-22: it throws when the function that decides has failed, and the test is told once", async () => {
		const rejected: unknown[] = [];
		const module = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				say: () =>
					make.action(async ({ emit, fail }) => {
						await emit(said, { text: "a" }).catch((error: unknown) => {
							rejected.push(error);
							fail(error);
						});
					}),
				onSaid: () => make.on(said),
			}),
		});

		const result = await runCase([module], (test) => {
			test
				.use(module)
				.onSaid()
				.transform(() => {
					throw new Error("boom");
				});
			test.use(module).say();
		});

		expect(rejected).toHaveLength(1);
		expect(result.failure?.code).toBe("ERR_HANDLER_THREW");
		expect(result.error?.match(/boom/g)).toHaveLength(1);
	});
});

describe("T-22: transform() without a result (D-14)", () => {
	type Line = { n: number } | undefined;
	type Role = "resource" | "server" | "proxy" | "client";
	/** What the types let through for an event whose message may be missing */
	const lost = (_: Line): undefined => undefined;

	function box(role: Role, secret: boolean) {
		const line = event<Line>("line", { secret }).of("line");
		const outcomes: unknown[] = [];
		const component = defineComponent({
			kind: "Box",
			name: "box",
			role,
			steps: (make) => ({
				send: (value?: { n: number }) =>
					make.action("send", async ({ emit }) => {
						outcomes.push(await emit(line, value));
					}),
				onLine: () => make.on(line),
				waitLine: () => make.wait(line),
			}),
		});
		return { component, outcomes };
	}
	const roles = ["resource", "server", "proxy", "client"] as const;

	describe.each(["a hook", "a wait", "a hook of init()", "a hook of a secret event"])("in %s", (place) => {
		it.each(roles)("T-22: it fails, and nothing goes on without its data, role %s", async (role) => {
			const { component, outcomes } = box(role, place === "a hook of a secret event");
			const scenario = new TestScenario({ name: "s", components: [component] });
			if (place === "a hook of init()") {
				scenario.init((test) => {
					test.use(component).onLine().transform(lost);
				});
			}

			const { testCases } = await scenario.run(
				testCase("one", (test) => {
					if (place === "a hook" || place === "a hook of a secret event") {
						test.use(component).onLine().transform(lost);
					}
					test.use(component).send({ n: 1 });
					if (place === "a wait") test.use(component).waitLine().timeout(500).transform(lost);
				})
			);

			const [result] = testCases;
			expect(result.failure?.code).toBe("ERR_INVALID_ANSWER");
			expect(result.error).toContain(
				'Box "box": transform() of "line" returned undefined, expected the message, or drop() to stop it.'
			);
			// The place is the step that has sent the message
			expect(result.error).toMatch(/At: test case "one", step \d\/\d send\("send"\)/);
			expect(outcomes).toEqual([]);
		});
	});

	it.each(roles)("T-22: a message that had no data may stay without, role %s", async (role) => {
		const { component, outcomes } = box(role, false);

		const result = await runCase([component], (test) => {
			test.use(component).onLine().transform(lost);
			test.use(component).send();
		});

		expect(result.error).toBeUndefined();
		expect(result.warnings).toEqual([]);
		expect(outcomes).toEqual([{ kind: "pass", message: undefined, isTaken: true, hasFailed: false }]);
	});

	it.each([
		"on",
		"wait",
	] as const)("T-22: for an event without a name the text has the method of the step, in %s()", async (mode) => {
		const line = event<Told>("line");
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				say: () => make.action(({ emit, fail }) => void emit(line, { text: "a" }).catch(fail)),
				onLine: () => make.on(line),
				waitLine: () => make.wait(line),
			}),
		});

		const { failure, error } = await runCase([box], (test) => {
			const steps = test.use(box);
			if (mode === "wait") steps.say();
			const chain = mode === "on" ? steps.onLine() : steps.waitLine();
			// As in JavaScript
			Reflect.apply(chain.transform, chain, [() => undefined]);
			if (mode === "on") steps.say();
		});

		expect(failure?.code).toBe("ERR_INVALID_ANSWER");
		expect(error).toContain(`transform() of "${mode}Line" returned undefined`);
	});
});

describe("T-22: hasFailed", () => {
	const said = event<Told, string>("said");
	const box = (role: "resource" | "server" | "proxy" | "client", outcomes: Array<Outcome<Told, string>>) =>
		defineComponent({
			kind: "Box",
			name: "box",
			role,
			steps: (make) => ({
				say: () =>
					make.action(async ({ emit }) => {
						outcomes.push(await emit(said, { text: "a" }));
					}),
				onSaid: () => make.on(said, { methods: ({ answer }) => ({ reply: answer }) }),
				waitSaid: () => make.wait(said),
			}),
		});
	type Steps = NonNullable<ReturnType<typeof box>["~testurio"]["steps"]>;
	const refused = () => false;

	const cases: Array<[string, (steps: Steps) => void, Outcome<Told, string>]> = [
		[
			"a check of the only hook",
			(p) => {
				p.onSaid().assert(refused);
				p.say();
			},
			{ kind: "pass", message: { text: "a" }, isTaken: true, hasFailed: true },
		],
		[
			"a check beside a drop()",
			(p) => {
				p.onSaid().assert(refused);
				p.onSaid().drop();
				p.say();
			},
			{ kind: "drop", hasFailed: true },
		],
		[
			"a check beside an answer",
			(p) => {
				p.onSaid().assert(refused);
				p.onSaid().reply(() => "yes");
				p.say();
			},
			{ kind: "answer", answer: "yes", hasFailed: true },
		],
		[
			"a check of a wait beside an answer",
			(p) => {
				p.onSaid().reply(() => "yes");
				p.say();
				p.waitSaid().assert(refused);
			},
			{ kind: "answer", answer: "yes", hasFailed: true },
		],
	];

	it.each(cases)("T-22: %s fails, in each role", async (_, body, expected) => {
		for (const role of ["resource", "server", "proxy", "client"] as const) {
			const outcomes: Array<Outcome<Told, string>> = [];
			const module = box(role, outcomes);

			const result = await runCase([module], (test) => body(test.use(module)));

			expect(result.failure?.code, role).toBe("ERR_ASSERTION");
			expect(outcomes, role).toEqual([expected]);
		}
	});
});

describe("T-22: label (D-42)", () => {
	const mail = event<{ to: string }>("mail");
	const get = event<string>("get");
	const seen: string[] = [];
	const inbox = defineComponent({
		kind: "Inbox",
		name: "inbox",
		steps: (make) => ({
			take: (to: string) =>
				make.action(to, async ({ emit }) => {
					await emit(mail, { to });
				}),
			onMail: (to: string) => make.on(mail, { label: to }),
			waitMail: (to: string) => make.wait(mail, { label: to, matcher: (one) => one.to === to }),
			waitBooks: () => make.wait(get.of("books"), { label: "two books" }),
		}),
	});

	it("T-22: it is in the name of a wait and in its messages", async () => {
		const result = await runCase([inbox], (test) => {
			test.use(inbox).take("bob@example.com");
			test.use(inbox).waitMail("ann@example.com").timeout(40);
		});

		expect(result.failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(result.steps[1].description).toBe("waitMail ann@example.com");
		expect(result.error).toContain('step 2/2 waitMail("ann@example.com"), Inbox "inbox"');
	});

	it("T-22: it follows the name of the event, which stays that of the records", async () => {
		const result = await runCase([inbox], (test) => {
			test.use(inbox).waitBooks().timeout(30);
		});

		expect(result.steps[0]).toMatchObject({ description: "waitBooks books: two books", messageType: "books" });
		expect(result.error).toContain('waitBooks("books: two books")');
	});

	it("T-22: it chooses nothing", async () => {
		const result = await runCase([inbox], (test) => {
			test
				.use(inbox)
				.onMail("ann")
				.assert((one) => void seen.push(`ann got ${one.to}`));
			test
				.use(inbox)
				.onMail("eve")
				.assert((one) => void seen.push(`eve got ${one.to}`));
			test.use(inbox).take("bob");
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual(["ann got bob", "eve got bob"]);
	});

	it("T-22: WARN_UNUSED_HOOK for drop(), delay() and a hook without functions, each with its label", async () => {
		const result = await runCase([inbox], (test) => {
			test.use(inbox).onMail("ann").drop();
			test.use(inbox).onMail("bob").delay(1);
			test.use(inbox).onMail("eve");
		});

		expect(result.status).toBe("passed");
		expect(result.warnings.map(({ code }) => code)).toEqual([
			"WARN_UNUSED_HOOK",
			"WARN_UNUSED_HOOK",
			"WARN_UNUSED_HOOK",
		]);
		for (const [index, name] of ["ann", "bob", "eve"].entries()) {
			expect(result.warnings[index].message).toContain(`onMail("${name}")`);
		}
	});
});

describe("T-22: two kinds of events with one name", () => {
	const request = event<number>("request");
	const response = event<number>("response");
	const shop = defineComponent({
		kind: "Shop",
		name: "shop",
		steps: (make) => ({
			send: (kind: "request" | "response", name: string) =>
				make.action(name, async ({ emit }) => {
					await emit((kind === "request" ? request : response).of(name), 1);
				}),
			waitRequest: (name: string) => make.wait(request.of(name)),
			waitResponse: (name: string) => make.wait(response.of(name), { matcher: () => false }),
		}),
	});

	it("T-22: a wait tells the kind of what arrived, each counted apart", async () => {
		const result = await runCase([shop], (test) => {
			test.use(shop).send("request", "sell");
			test.use(shop).send("response", "sell");
			test.use(shop).waitRequest("buy").timeout(40);
		});

		expect(result.error).toContain('waited for request "buy"');
		expect(result.error).toContain('Arrived instead: request "sell" (1), response "sell" (1)');
	});

	it("T-22: a wait for a response does not say that its matcher refused the request", async () => {
		const result = await runCase([shop], (test) => {
			test.use(shop).send("request", "buy");
			test.use(shop).waitResponse("buy").timeout(40);
		});

		expect(result.error).toContain('waited for response "buy"');
		expect(result.error).toContain('Arrived instead: request "buy" (1)');
		expect(result.error).not.toContain("did not accept it");
	});

	it("T-22: the text of a wait names the step that has got the message", async () => {
		const result = await runCase([shop], (test) => {
			test.use(shop).send("request", "buy");
			test.use(shop).waitRequest("buy");
			test.use(shop).waitRequest("buy").timeout(30);
		});

		expect(result.failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(result.error).toMatch(/step 2.*waitRequest\("buy"\)/);
	});
});

describe("T-22: a test case of its own", () => {
	it("T-22: its part is opened at the first use and closed with the test case", async () => {
		const log: string[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			testCase: {
				open: ({ testCase }) => {
					log.push(`open ${testCase?.name}`);
					return { of: testCase?.name };
				},
				close: (own) => {
					log.push(`close ${own.of}`);
				},
			},
			steps: (make) => ({
				use: () =>
					make.action(async ({ own }) => {
						log.push(`use ${(await own()).of}`);
					}),
				idle: () => make.action(() => {}),
			}),
		});

		const { testCases } = await runCases([box], {
			one: (test) => {
				test.use(box).use();
				test.use(box).use();
			},
			two: (test) => test.use(box).idle(),
		});

		expect(testCases.map(({ error }) => error)).toEqual([undefined, undefined]);
		expect(log).toEqual(["open one", "use one", "use one", "close one"]);
	});

	it.each([
		["when its test case has ended", 1000],
		["when the component has stopped", 20],
	])("T-22: a part that opens %s is closed too, with the state of its component", async (_, stopTimeout) => {
		const opening = Promise.withResolvers<string>();
		const closed = Promise.withResolvers<unknown>();
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: () => "the state",
			testCase: {
				open: () => opening.promise,
				close: (own, state) => closed.resolve([own, state]),
			},
			steps: (make) => ({
				use: () =>
					make.action(({ own }) => {
						void own();
					}),
			}),
		});
		const running = runCases([box], { one: (test) => test.use(box).use() }, { stopTimeout });

		if (stopTimeout < 1000) await running;
		else await sleep(50);
		opening.resolve("the part");

		expect(await closed.promise).toEqual(["the part", "the state"]);
		await running;
	});

	it("T-22: steps() is called once for each test case, and knows which one it is", async () => {
		const seen: string[] = [];
		let made = 0;
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: ({ testCase }) => {
				seen.push(`start ${testCase?.name}`);
			},
			steps: (make: StepMaker<void, unknown>) => {
				const own = ++made;
				seen.push(`steps ${make.testCase?.name}`);
				return {
					go: () =>
						make.action(({ testCase }) => {
							seen.push(`step ${testCase?.name} ${own}`);
						}),
				};
			},
		});
		const twice = (test: TestCaseBuilder) => {
			test.use(box).go();
			test.use(box).go();
		};

		const { testCases } = await runCases([box], { one: twice, two: twice });

		expect(testCases.map(({ error }) => error)).toEqual([undefined, undefined]);
		expect(made).toBe(2);
		expect(seen.toSorted()).toEqual(
			["start undefined", "steps one", "steps two", "step one 1", "step one 1", "step two 2", "step two 2"].toSorted()
		);
	});
});

describe("T-22: what a module says", () => {
	it("T-22: warn() is a warning of the test case with the code of the module", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ go: () => make.action(({ warn }) => warn("box/SLOW", "the lid was slow")) }),
		});

		const result = await runCase([box], (test) => test.use(box).go());

		expect(result.status).toBe("passed");
		expect(result.warnings).toMatchObject([{ code: "box/SLOW", message: 'Box "box": the lid was slow' }]);
	});

	it("T-22: fail() fails the test case", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ go: () => make.action(({ fail }) => fail(new Error("the lid fell off"))) }),
		});

		const result = await runCase([box], (test) => test.use(box).go());

		expect(result.status).not.toBe("passed");
		expect(result.error).toContain("the lid fell off");
	});

	it("T-22: an error of moduleError() has its code and tells how to mend it", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				open: () =>
					make.action("lid", () => {
						throw moduleError("box/STUCK", "the lid does not open", { fix: "use a lever." });
					}),
			}),
		});

		const result = await runCase([box], (test) => test.use(box).open());

		expect(result.failure?.code).toBe("box/STUCK");
		expect(result.error).toContain("the lid does not open");
		expect(result.error).toContain("Fix: use a lever.");
		expect(result.error).toContain('open("lid")');
		expect(result.error).toMatch(/extend-steps\.test\.ts:\d+:\d+/);
	});

	it("T-22: a mock server warns of a message with a name that nobody takes, not of an event without one", async () => {
		const opened = event<object>("connection");
		const line = event<object>("line");
		const box = (role: "server" | "client") =>
			defineComponent({
				kind: "Box",
				name: "box",
				role,
				steps: (make) => ({
					go: () =>
						make.action(async ({ emit }) => {
							await emit(opened, {});
							await emit(line.of("hello"), {});
						}),
				}),
			});
		const warningsOf = async (role: "server" | "client") => {
			const component = box(role);
			return (await runCase([component], (test) => test.use(component).go())).warnings ?? [];
		};

		expect(await warningsOf("server")).toMatchObject([
			{ code: "WARN_UNEXPECTED_MESSAGE", message: expect.stringContaining('unexpected line "hello"') },
		]);
		expect(await warningsOf("client")).toEqual([]);
	});

	it.each([
		["of the scenario", true],
		["of the test case", false],
	])("T-22: a component %s whose start() has failed does no step and is not stopped", async (_, isShared) => {
		const log: string[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: () => {
				throw new Error("the lid is gone");
			},
			stop: () => {
				log.push("stop");
			},
			steps: (make) => ({
				go: () =>
					make.action(() => {
						log.push("go");
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: isShared ? [box] : [] });
		const one = testCase("one", (test) => test.use(box).go()).after((test) => test.use(box).go());

		const { testCases } = await scenario.run(one);

		expect(testCases[0].error).toContain("the lid is gone");
		// after() of a test case runs all the same
		if (!isShared) expect(testCases[0].error).toContain("not started");
		expect(log).toEqual([]);
	});

	it("T-22: timeLimit() is the limit, and none while a debugger is attached", () => {
		expect(timeLimit(5)).toBe(5);
		const told = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		inspector.open(0, "127.0.0.1");
		try {
			expect(timeLimit(5)).toBeUndefined();
		} finally {
			inspector.close();
			told.mockRestore();
		}
	});
});
