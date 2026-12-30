/** A payment terminal: chains that give back the steps, a question that waits for its answer, a state that init() leaves */
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ValueOrFactory } from "testurio";
import {
	type DescribedArguments,
	defineComponent,
	event,
	isSecretField,
	moduleError,
	timeLimit,
} from "testurio/extend";

type Kind = "field" | "key" | "text";
export interface Question {
	message: string;
	yes(): void;
	no(): void;
}
/** Stands for the library that drives the device */
class FakeTerminal {
	readonly texts = new Map<string, string>();
	readonly listeners = { question: (_: Question) => {}, fault: (_: Error) => {} };
	isClosed = false;
	/** Tells whose payment it is */
	readonly mark: string | undefined;
	readonly settings: Map<string, string>;
	constructor(mark: string | undefined, settings: Map<string, string>) {
		this.mark = mark;
		this.settings = settings;
	}
	async press(key: string, { timeout, signal }: { timeout: number; signal: AbortSignal }) {
		if (key === "missing") throw new Error('there is no key "missing"');
		if (key === "break") this.listeners.fault(new Error("no paper"));
		// Waits for the key, and ends with its signal
		for (const end = Date.now() + timeout; key === "late" && !this.texts.has("enabled"); await sleep(5)) {
			signal.throwIfAborted();
			if (Date.now() > end) throw new Error(`no answer within ${timeout} ms`);
		}
		// The key may have come while the signal ended
		signal.throwIfAborted();
		if (key === "pay")
			await new Promise<void>((done) =>
				this.listeners.question({
					message: "Pay now?",
					yes: () => {
						this.texts.set("status", "paid");
						done();
					},
					no: () => {
						this.texts.set("status", "cancelled");
						done();
					},
				})
			);
		this.texts.set("pressed", key);
	}
	/** The error of another library: name "Error" and a field matcherResult */
	async expectText(name: string, text: string, isNot: boolean, limit: number) {
		const end = Date.now() + limit;
		while ((this.texts.get(name) === text) === isNot) {
			if (limit > 0 && Date.now() > end)
				throw Object.assign(
					new Error(`${isNot ? "not." : ""}toShow() failed\nExpected: ${text}\nReceived: ${this.texts.get(name)}`),
					{ matcherResult: { pass: isNot, actual: this.texts.get(name) } }
				);
			await sleep(5);
		}
	}
}

const question = event<Question, "yes" | "no">("question");
const fault = event<Error>("fault");

type Names<E, K extends Kind> = { [N in keyof E]: E[N] extends K ? N : never }[keyof E] & string;
interface Matchers<Chain> {
	toShow(text: string): Chain;
}
interface Checks<Chain> extends Matchers<Chain> {
	not: Matchers<Chain>;
}
/** `assert()` stays until the next step */
interface Assertable<Chain> {
	assert(...check: DescribedArguments<(value: string) => unknown>): Pick<Chain, keyof Chain> & Assertable<Chain>;
}
interface Value<Chain> extends Assertable<Chain> {
	retry(again: (value: string) => boolean): Assertable<Chain>;
}
/** Methods return `this`, so the steps of withSteps() can follow in the chain */
export interface TerminalSteps<E> {
	menu(name: string): this;
	type(field: Names<E, "field">, text: ValueOrFactory<string>): this;
	press(key: keyof E & string, options?: { timeout?: number }): this;
	expect(part: keyof E & string): Checks<this>;
	read(part: keyof E & string): Value<this>;
}

export interface TerminalOptions<E> {
	parts: E;
	/** Gets 'open' and 'close' of each part */
	log?: string[];
	isPlugged?: boolean;
	/** Where the screens of failed test cases are written. Absolute */
	dir: string;
}

export function terminal<E extends Record<string, Kind>>(
	name: string,
	{ log = [], isPlugged = true, dir }: TerminalOptions<E>
) {
	return defineComponent({
		kind: "Terminal",
		name,
		start: () => {
			if (!isPlugged) throw moduleError("terminal/NOT_PLUGGED", "the terminal does not answer", { fix: "plug it in." });
			return { settings: new Map<string, string>() };
		},
		testCase: {
			open: ({ state, testCase, emit, fail, warn }) => {
				// init() changes the common settings, and every test case begins with a copy of them
				const device = new FakeTerminal(testCase?.id, testCase ? new Map(state.settings) : state.settings);
				log.push("open");
				device.listeners.question = (asked) => {
					emit(question, asked).then(
						(told) => {
							if (told.kind === "answer" && told.answer === "yes") return asked.yes();
							// The device waits for an answer, so nothing can end here without one
							if (told.kind === "drop")
								fail(
									moduleError("terminal/QUESTION_DROPPED", `the question "${asked.message}" cannot be dropped`, {
										fix: "use no() in place of drop().",
									})
								);
							if (told.kind === "pass" && !told.isTaken)
								warn("terminal/QUESTION", `nobody answered "${asked.message}", so the answer was no`);
							asked.no();
						},
						() => asked.no()
					);
				};
				device.listeners.fault = (error) => {
					emit(fault, error).then((told) => {
						if (told.kind === "pass" && !told.isTaken) warn("terminal/FAULT", error.message);
					}, fail);
				};
				return device;
			},
			close: (device) => {
				device.isClosed = true;
				log.push("close");
			},
		},
		steps: (make) => {
			const steps: TerminalSteps<E> = {
				menu: (title) => {
					make.action(title, async ({ own }) => {
						await own();
					});
					return steps;
				},
				type: (field, text) => {
					make.action(field, async ({ own, value }) => {
						(await own()).texts.set(field, await value(text));
					});
					return steps;
				},
				press: (key, { timeout = 100 } = {}) => {
					make.action(key, async ({ own, signal }) => (await own()).press(key, { timeout, signal }));
					return steps;
				},
				expect: (part) => {
					/** Known when the matcher is called */
					let matcher = "";
					let check = async (_: FakeTerminal): Promise<void> => {
						throw moduleError("terminal/NO_MATCHER", `expect("${part}") has no matcher`);
					};
					make.check(
						() => (matcher ? `${part} ${matcher}` : part),
						async ({ own }) => check(await own()),
						{ secret: isSecretField({}, part) }
					);
					const matchers = (isNot: boolean): Matchers<TerminalSteps<E>> => ({
						toShow: (text) => {
							matcher = `${isNot ? "not." : ""}toShow`;
							check = (device) => device.expectText(part, text, isNot, timeLimit(100) ?? 0);
							return steps;
						},
					});
					return { ...matchers(false), not: matchers(true) };
				},
				/** After a check of the value the chain goes on, and further checks of it stay possible */
				read: (part) => {
					const value = make.call(part, async ({ own }) => (await own()).texts.get(part) ?? "");
					const shown: Value<TerminalSteps<E>> = {
						assert: (...check) => {
							value.assert(...check);
							return { ...steps, assert: shown.assert };
						},
						retry: (again) => {
							value.retry(again, { interval: 5, timeout: 100 });
							return { assert: shown.assert };
						},
					};
					return shown;
				},
			};
			return Object.assign(steps, {
				run: <T>(title: string, work: (tools: { device: FakeTerminal; signal: AbortSignal }) => T | Promise<T>) =>
					make.call(title, async ({ own, signal }) => work({ device: await own(), signal })),
				onQuestion: ({ matcher }: { matcher?: (asked: Question) => boolean } = {}) =>
					make.on(question, {
						matcher,
						methods: ({ answer }) => ({ yes: () => answer(() => "yes"), no: () => answer(() => "no") }),
					}),
				onFault: () => make.on(fault),
				/** For a hook of another component: only what belongs to this test case */
				isMine: (payment: { mark?: string }) => payment.mark === make.testCase?.id,
			});
		},
		stepsEnded: ({ own, warn }) => {
			if (own?.texts.has("receipt"))
				warn("terminal/RECEIPT", `a receipt was left${own.isClosed ? " in a closed terminal" : ""}`);
		},
		testCaseFailed: async ({ own, testCase, attach }) => {
			if (own) attach(await screen(dir, testCase.id, own));
		},
	});
}

async function screen(dir: string, id: string, device: FakeTerminal) {
	const path = resolve(dir, `${id}.txt`);
	await mkdir(resolve(path, ".."), { recursive: true });
	await writeFile(path, device.isClosed ? "CLOSED" : JSON.stringify([...device.texts]));
	return { name: "Screen", contentType: "text/plain", path };
}
