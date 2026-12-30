/** withSteps() of testurio/extend: wrong arguments in JavaScript, and what it leaves as it is */

import { Client, HttpProtocol, Server, stopKept, TestScenario, testCase } from "testurio";
import { defineComponent, event, withSteps } from "testurio/extend";
import { afterEach, describe, expect, it } from "vitest";
import { runCase } from "../helpers/run-case";

afterEach(async () => {
	await stopKept();
});

const newBox = (lifetime: "scenario" | "run" = "scenario", log: string[] = []) =>
	defineComponent({
		kind: "Box",
		name: "box",
		lifetime,
		start: () => log.push("start"),
		resume: () => log.push("resume"),
		expose: (state) => ({ starts: () => state() }),
		steps: (make) => ({
			go: (name: string) => {
				make.action(name, () => {
					log.push(name);
				});
			},
			day: () => new Date(0),
		}),
	});

function refusalOf(act: () => unknown): unknown {
	try {
		act();
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("withSteps() in JavaScript", () => {
	it.each([
		["a number in place of the component", [5, () => ({})], "component", "a component"],
		["nothing in place of the component", [undefined, () => ({})], "component", "a component"],
		["another object", [{ name: "box" }, () => ({})], "component", "a component"],
		["no function", [newBox()], "more", "a function that returns an object with the new steps"],
	])("%s is an error where it is written", (_, given, argument, expected) => {
		const error = refusalOf(() => Reflect.apply(withSteps, undefined, given));

		expect(error).toMatchObject({ code: "ERR_INVALID_ARGUMENT" });
		expect(String(error)).toContain("withSteps");
		expect(String(error)).toContain(argument);
		expect(String(error)).toContain(expected);
	});

	it("a function that returns no object is an error at use()", async () => {
		const box = newBox();
		const more: unknown = Reflect.apply(withSteps, undefined, [box, () => undefined]);
		let error: unknown;

		await runCase([box], (test) => {
			error = refusalOf(() => Reflect.apply(test.use, test, [more]));
		});

		expect(error).toMatchObject({ code: "ERR_INVALID_OPTION" });
		expect(String(error)).toContain("withSteps()");
	});
});

describe("what withSteps() leaves as it is", () => {
	it("the class, the names and the properties of the component", async () => {
		const protocol = new HttpProtocol();
		const server = new Server("shop", { protocol, listenAddress: { host: "localhost", port: 0 } });
		const more = withSteps(server, () => ({ ping: () => {} }));
		const box = newBox();
		const moreOfBox = withSteps(box, () => ({ ping: () => {} }));
		let ports: number[] = [];
		let starts = 0;

		const result = await runCase([more, moreOfBox], (test) => {
			ports = [more.address.port, server.address.port];
			starts = moreOfBox.starts();
			test.use(moreOfBox).go("a");
		});

		expect(result.status).toBe("passed");
		expect(more).toBeInstanceOf(Server);
		expect(more).not.toBeInstanceOf(Client);
		expect([more.name, more.kind, moreOfBox.name, moreOfBox.kind]).toEqual(["shop", "Server", "box", "Box"]);
		expect(ports[0]).toBeGreaterThan(0);
		expect(ports[0]).toBe(ports[1]);
		expect(starts).toBe(1);
	});

	it("a value that is no chain, for example a date", async () => {
		const more = withSteps(newBox(), () => ({ ping: () => {} }));
		let year = 0;

		const result = await runCase([more], (test) => {
			const steps = test.use(more);
			year = steps.day().getUTCFullYear();
			steps.go("a");
		});

		expect(result.status).toBe("passed");
		expect(year).toBe(1970);
	});

	it("the steps are the same object in one test case, and other ones in the next", async () => {
		const more = withSteps(newBox(), (steps) => ({ twice: () => [steps.go("a"), steps.go("b")] }));
		const seen: unknown[] = [];
		const body = testCase("one", (test) => {
			seen.push(test.use(more), test.use(more));
			test.use(more).twice();
		});

		await new TestScenario({ name: "s", components: [more] }).run([
			body,
			testCase("two", (test) => void seen.push(test.use(more))),
		]);

		expect(seen[0]).toBe(seen[1]);
		expect(seen[0]).not.toBe(seen[2]);
	});

	it("the chain of a hook gets no added step, and an own step of a chain is not hidden", async () => {
		const line = event<string>("line");
		const reader = defineComponent({
			kind: "Reader",
			name: "reader",
			steps: (make) => {
				const steps = {
					onLine: () => make.on(line),
					start: () => steps,
					page: () => ({ next: () => steps, ping: () => "of the page" }),
				};
				return steps;
			},
		});
		const once = withSteps(reader, () => ({ ping: () => "added" }));
		const twice = withSteps(once, () => ({ pong: () => "added later" }));
		const seen: unknown[] = [];

		await runCase([reader], (test) => {
			const steps = test.use(twice);
			seen.push("ping" in steps.onLine(), steps.page().ping(), steps.ping());
			// What a page gives back has the steps of both
			const next = steps.page().next();
			seen.push("ping" in next, "pong" in next, next === steps, steps.start() === steps);
		});

		expect(seen).toEqual([false, "of the page", "added", true, true, true, true]);
	});

	it("a method of an own class with a private field", () => {
		class Counted extends Client<HttpProtocol> {
			readonly #limit = 3;
			limit() {
				return this.#limit;
			}
		}
		const client = new Counted("api", { protocol: new HttpProtocol(), targetAddress: { host: "localhost", port: 1 } });

		expect(withSteps(client, () => ({ ping: () => {} })).limit()).toBe(3);
	});

	it("a kept component: its variant in the next scenario is the one that runs already", async () => {
		const log: string[] = [];
		const box = newBox("run", log);
		const more = withSteps(box, (steps) => ({ twice: () => [steps.go("a"), steps.go("b")] }));

		await new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).go("x")));
		const { passed } = await new TestScenario({ name: "t", components: [more] }).run(
			testCase("one", (test) => void test.use(more).twice())
		);

		expect(passed).toBe(true);
		expect(log).toEqual(["start", "x", "resume", "a", "b"]);
	});
});

describe("one component, with and without more steps", () => {
	const api = () => new Client("api", { protocol: new HttpProtocol(), targetAddress: { host: "localhost", port: 1 } });

	it.each([
		["a built-in one and its variant", () => [api()].flatMap((one) => [one, withSteps(one, () => ({}))]), "Client"],
		["one of a module and its variant", () => [newBox()].flatMap((one) => [one, withSteps(one, () => ({}))]), "Box"],
		[
			"two variants",
			() => [api()].flatMap((one) => [withSteps(one, () => ({})), withSteps(one, () => ({ ping: () => {} }))]),
			"Client",
		],
		["the same one", () => [api()].flatMap((one) => [one, one]), "Client"],
	])("%s in `components` are refused, and the text says what to do", (_, components, kind) => {
		const error = refusalOf(() => new TestScenario({ name: "s", components: components() }));

		expect(error).toMatchObject({ code: "ERR_DUPLICATE_COMPONENT" });
		expect(String(error)).toContain(`The same component is listed twice: "${kind === "Box" ? "box" : "api"}"`);
		expect(String(error)).toContain("Fix: list it once, with or without the steps of withSteps(). use() takes both.");
	});

	it("two components with one name keep their text", () => {
		const error = refusalOf(() => new TestScenario({ name: "s", components: [api(), withSteps(api(), () => ({}))] }));

		expect(String(error)).toContain('Two different components are named "api" (Client and Client).');
		expect(String(error)).toContain("Fix: give every component its own name, or pass the same object to use().");
	});

	it("listed once, use() takes both", async () => {
		const log: string[] = [];
		const box = newBox("scenario", log);
		const twice = withSteps(box, (steps) => ({ twice: () => [steps.go("a"), steps.go("b")] }));

		const { status } = await runCase([box], (test) => {
			test.use(twice).twice();
			test.use(box).go("c");
		});

		expect(status).toBe("passed");
		expect(log).toEqual(["start", "a", "b", "c"]);
	});
});

describe("added steps on what a step returns", () => {
	it("an object with steps that a step gives back has them too", async () => {
		const log: string[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				room: (name: string) => ({ open: () => make.action(name, () => void log.push(`open ${name}`)) }),
				note: (text: string) => make.action(text, () => void log.push(text)),
			}),
		});
		const loud = withSteps(box, (steps) => ({ shout: (text: string) => steps.note(text.toUpperCase()) }));

		const { status, error } = await runCase([loud], (test) => {
			const room = test.use(loud).room("hall");
			room.open();
			Reflect.apply(Reflect.get(room, "shout"), room, ["hi"]);
		});

		expect(error).toBeUndefined();
		expect(status).toBe("passed");
		expect(log).toEqual(["open hall", "HI"]);
	});
});
