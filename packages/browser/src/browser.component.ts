/**
 * Browser: a page of the tested system, with the steps of Playwright.
 *
 * One browser for the component, one context with one page for each test case. What init() has left in cookies and
 * storage is the start of every test case.
 */

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BrowserContext, Dialog, Locator, Page, Browser as Process } from "playwright";
import { chromium, firefox, webkit } from "playwright";
import { type Expect, expect } from "playwright/test";
import type { Lifetime, ResultAttachment, TestWarning } from "testurio";
import {
	addressOrFunctionCheck,
	BaseComponent,
	type ComponentAddresses,
	checkBoolean,
	checkComponentOptions,
	checkDuration,
	checkLifetime,
	createError,
	createWarning,
	Deadline,
	formatAddress,
	type Handler,
	type Hook,
	type ITestCaseContext,
	invalidOption,
	isObject,
	type OptionCheck,
	patience,
	required,
	runWithRetry,
	type Step,
	type StepContext,
	sleep,
	toError,
	typedMatcher,
	withLimit,
} from "testurio/internal";
import { BrowserStepBuilder, DialogParams, MARK, PageErrorParams } from "./browser.step-builder.js";
import { makeFiles } from "./files.js";
import { type CallContext, OwnWork, PageCall, runCall, TYPING } from "./page-call.js";
import { ACTIONS, MATCHERS, WAY_OUT } from "./page-steps.js";
import { PageWatch } from "./page-watch.js";
import { type Clean, cleanAll, cleanError, cleaner, startError } from "./playwright-error.js";
import type { Session } from "./session.js";
import type { BrowserOptions, BrowserSteps, DialogInfo, Tab } from "./types.js";

const ENGINES = { chromium, firefox, webkit };
const DEFAULT_TIMEOUT = 10_000;
/** A browser that starts at all needs a few seconds (ms). Playwright would wait 180 s. */
const START_LIMIT = 30_000;
/** How long the end of init() waits for what its page has begun (ms), as a test case does it */
const INIT_LIMIT = 1000;
/** A page needs that long to come to what its script has put off with setTimeout(..., 0) or to the next frame (ms) */
const NEXT_TASK = 20;
/** For a page that does not answer (ms) */
const SETTLE_LIMIT = 500;
/**
 * A browser that has not ended by then goes on alone (ms). Playwright kills it after 30 s if this process still runs.
 * Half of the default `stopTimeout`: the component does not hear which one the scenario has.
 */
const STOP_LIMIT = 2500;
/** The part of it for the pages that are open. The browser closes them too, but only here a page can end its files. */
const PAGES_LIMIT = 1000;
const NO_PATH = "give the path to definePage().";

class DialogEvent {
	readonly type = "dialog";
	constructor(readonly payload: DialogInfo) {}
}

class PageErrorEvent {
	readonly type = "pageError";
	constructor(readonly payload: Error) {}
}

const checkEngine: OptionCheck = (owner, path, value) => {
	const names = Object.keys(ENGINES);
	if (typeof value === "string" && names.includes(value)) return;
	throw invalidOption(owner, path, `one of ${names.map((name) => `"${name}"`).join(", ")}`, value);
};

/** Options of Playwright. Those in `own` are set by testurio. */
function checkPlaywright(...own: string[]): OptionCheck {
	return (owner, path, value) => {
		if (!isObject(value)) throw invalidOption(owner, path, "an object with options of Playwright", value);
		const wrong = own.find((name) => name in value);
		if (wrong) throw invalidOption(owner, `${path}.${wrong}`, "left out, because testurio sets it", value[wrong]);
	};
}

const checkText: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string" || !value) throw invalidOption(owner, path, "a text that is not empty", value);
};

/** Playwright closes the browser on a signal and ends the process. Somebody else who listens does it better. */
function isFree(signal: NodeJS.Signals): boolean {
	return process.listenerCount(signal) === 0;
}

/** Wait for what has happened in the page already: its events come before the answer */
async function settle(page: Page): Promise<void> {
	await sleep(NEXT_TASK);
	const answer = page.evaluate(() => {});
	await withLimit(answer, SETTLE_LIMIT, () => new Error("no answer")).catch(() => {});
}

/**
 * Wait for the end of `work`, but not longer than `limit` ms. Nobody hears of what comes later.
 *
 * @returns Whether it has ended
 */
async function upTo(limit: number, work: Promise<unknown>): Promise<boolean> {
	const isOver = new Error("The time is over");
	try {
		await withLimit(work, limit, () => isOver);
		return true;
	} catch (error) {
		if (error !== isOver) throw error;
		return false;
	}
}

/**
 * Whether the page itself says that a text is secret, whatever the test calls the element. Asked when the text is in:
 * before that the element may be missing. One that is gone or does not answer counts as one.
 */
async function isPasswordField(target: object): Promise<boolean> {
	if (!isLocator(target)) return false;
	// Of a label Playwright fills the field that belongs to it
	const types = target.evaluateAll((all) => all.map((one) => Reflect.get(Reflect.get(one, "control") ?? one, "type")));
	return withLimit(types, SETTLE_LIMIT, () => new Error("no answer")).then(
		(found) => found.length === 0 || found.includes("password"),
		() => true
	);
}

function cleanName(step: Step, clean: Clean): void {
	if (step.description) step.description = clean(step.description);
}

function isLocator(value: object): value is Locator {
	return "evaluateAll" in value;
}

export class Browser extends BaseComponent<BrowserSteps> {
	readonly role = "client";
	readonly lifetime: Lifetime;
	private readonly options: BrowserOptions;
	/** Tells the requests of two components apart */
	private readonly id = randomUUID().slice(0, 8);
	private browser?: Process;
	/** Cookies and storage at the end of init() */
	private storage?: Awaited<ReturnType<BrowserContext["storageState"]>>;
	/** By test case; undefined stands for init() and stop() */
	private readonly opening = new Map<string | undefined, Promise<Session>>();
	private readonly sessions = new Map<string | undefined, Session>();
	/** The pages of this browser that are not closed yet */
	private closing = new Set<Promise<void>>();
	/** The end of the last scenario of a kept browser. It can last longer than the scenario waits for it. */
	private clearing?: Promise<void>;
	/**
	 * What was typed into elements with the name of a secret, or that the page marks as a password. For all pages: what
	 * init() has typed is shown by those of the test cases.
	 */
	private readonly secrets = new Set<string>();
	/** Function and parameters of the elements that the page has marked as a password */
	private passwords: Array<readonly unknown[]> = [];

	constructor(name: string, options: BrowserOptions) {
		checkComponentOptions(new.target.name, name, options, {
			targetAddress: required(addressOrFunctionCheck({ noPathHint: NO_PATH })),
			browser: checkEngine,
			launch: checkPlaywright("handleSIGINT", "handleSIGTERM", "handleSIGHUP"),
			context: checkPlaywright("baseURL"),
			timeout: checkDuration,
			trace: checkBoolean,
			withoutScreenshots: checkBoolean,
			outputDir: checkText,
			lifetime: checkLifetime,
		});
		super(name);
		this.options = options;
		this.lifetime = options.lifetime ?? "scenario";
	}

	createStepBuilder(context: ITestCaseContext): BrowserSteps {
		return new BrowserStepBuilder(context, this);
	}

	getAddresses(): ComponentAddresses {
		const { targetAddress } = this.options;
		return { target: typeof targetAddress === "function" ? undefined : targetAddress };
	}

	/** Value of the cookie that every request of this test case has. @internal */
	markOf(testCaseId: string | undefined): string {
		return `${this.id}-${testCaseId ?? "init"}`;
	}

	// ─── Browser ───

	protected async doStart(): Promise<void> {
		const { browser = "chromium", launch } = this.options;
		try {
			this.browser = await ENGINES[browser].launch({
				...launch,
				// 0: no limit
				timeout: launch?.timeout ?? patience(START_LIMIT) ?? 0,
				handleSIGINT: isFree("SIGINT"),
				handleSIGTERM: isFree("SIGTERM"),
				handleSIGHUP: isFree("SIGHUP"),
			});
			// Those of the browser before may hang until Playwright kills it
			this.closing = new Set();
		} catch (error) {
			throw startError(error, this.options, this.place());
		}
	}

	/** The next scenario of a kept browser begins */
	async resume(): Promise<void> {
		await this.clearing?.catch(() => {});
		if (!this.browser) await this.doStart();
	}

	protected async doStop(): Promise<void> {
		const { browser } = this;
		const endsAt = performance.now() + STOP_LIMIT;
		this.browser = undefined;
		try {
			await upTo(PAGES_LIMIT, this.clearHooks());
		} finally {
			if (browser) await upTo(endsAt - performance.now(), browser.close());
		}
	}

	// ─── Page of a test case ───

	private get limit(): number {
		return patience(this.options.timeout ?? DEFAULT_TIMEOUT) ?? 0;
	}

	/** The page opens with the first step that needs it */
	private sessionOf(step: Step): Promise<Session> {
		const key = step.testCaseId;
		const known = this.opening.get(key);
		if (known) return known;
		const opening = this.open(step);
		this.opening.set(key, opening);
		return opening;
	}

	private async open(step: Step): Promise<Session> {
		const { browser } = this;
		if (!browser) throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method: step.type });
		// A page can live longer than its scenario when the browser does not close in time
		const isOurs = () => this.browser === browser;
		const key = step.testCaseId;
		const { targetAddress, context: options, trace } = this.options;
		const address =
			typeof targetAddress === "function" ? await this.callUser(step, "targetAddress", targetAddress) : targetAddress;
		const { origin } = new URL(`http${address.tls ? "s" : ""}://${formatAddress(address)}`);
		const storage = this.storage && { storageState: this.storage };
		const context = await browser.newContext({ ...options, ...storage, baseURL: origin });
		try {
			context.setDefaultTimeout(this.limit);
			await context.addCookies([{ name: MARK, value: this.markOf(key), url: origin, httpOnly: true }]);
			if (trace) await context.tracing.start({ screenshots: true, snapshots: true });
			const watch = new PageWatch(this.place(), origin, {
				onDialog: async (dialog) => isOurs() && this.answer(dialog, key),
				onPageError: (error) => isOurs() && this.takePageError(error, key),
				track: (work) => void (isOurs() && this.trackRunning(key, work)),
				fail: (error) => {
					if (isOurs()) this.trackUnhandledError(toError(cleanError(error, this.cleaner())), key);
				},
			});
			const page = await context.newPage();
			watch.start(context, page);
			const session = { name: step.testCaseName ?? "init", context, page, watch };
			if (isOurs()) this.sessions.set(key, session);
			return session;
		} catch (error) {
			await context.close();
			throw error;
		}
	}

	private close(key: string | undefined): Promise<void> {
		const work = this.closeSession(key);
		const { closing } = this;
		closing.add(work);
		const end = () => void closing.delete(work);
		work.then(end, end);
		return work;
	}

	private async closeSession(key: string | undefined): Promise<void> {
		const opening = this.opening.get(key);
		this.opening.delete(key);
		// Its step has told why it did not open
		const session = await opening?.catch(() => undefined);
		// The next scenario may have one with the same key already
		if (session && this.sessions.get(key) === session) this.sessions.delete(key);
		await session?.context.close();
	}

	override async clearHooks(testCaseId?: string): Promise<void> {
		super.clearHooks(testCaseId);
		if (testCaseId !== undefined) return this.close(testCaseId);
		this.storage = undefined;
		this.secrets.clear();
		this.passwords = [];
		for (const key of this.opening.keys()) void this.close(key);
		this.clearing = this.closePages();
		return this.clearing;
	}

	/** A kept browser that does not answer would hang the next scenario. It is left alone, as in doStop(). */
	private async closePages(): Promise<void> {
		const { browser } = this;
		const isClosed = await upTo(browser ? STOP_LIMIT : 0, Promise.all(this.closing));
		if (isClosed || !browser || this.browser !== browser) return;
		// resume() starts another one
		this.browser = undefined;
		browser.close().catch(() => {});
	}

	// ─── Steps ───

	async executeStep(
		step: Step,
		{ signal = new AbortController().signal, steps = [] }: StepContext = {}
	): Promise<void> {
		if (step.mode === "hook") return;
		try {
			await this.runStep(step, signal);
		} finally {
			// Others may name the text that this step has typed, also those that will not run
			const clean = this.cleaner();
			for (const other of steps) if (other.component === this) cleanName(other, clean);
		}
	}

	private async runStep(step: Step, signal: AbortSignal): Promise<void> {
		const { params } = step;
		// Not less than the default: a short limit is meant for the page, not for the browser
		const limit = this.limit && Math.max(this.limit, DEFAULT_TIMEOUT);
		const session = await withLimit(this.sessionOf(step), limit, () =>
			createError("ERR_STEP_TIMEOUT", {
				...this.place(),
				method: "page",
				description: step.description,
				timeout: limit,
			})
		);
		if (params instanceof PageCall) await this.runPageCall(step, params, session, signal);
		else if (params instanceof OwnWork) await this.runOwnWork(step, params, session, signal);
		else throw this.unknownStep(step);
	}

	private tabOf({ page, context }: Session, signal: AbortSignal): Tab {
		const limited: Expect = expect.configure({ timeout: this.limit });
		return { page, context, expect: limited, signal };
	}

	private async runPageCall(step: Step, call: PageCall, session: Session, signal: AbortSignal): Promise<void> {
		const { method = "", retry } = call;
		const { page, watch } = session;
		let { isSecret } = call;
		let found: readonly unknown[] = [];
		/** What this step has typed or read */
		const texts = new Set<string>();
		const note = (value: unknown) => {
			if (typeof value !== "string") return;
			texts.add(value);
			if (isSecret) this.secrets.add(value);
		};
		const contextOf = (tab: Tab): CallContext => ({
			tab,
			callUser: (name, run) => this.callUser(step, name, run),
			onFound: (...element) => {
				found = element;
				isSecret ||= this.passwords.some((known) => isDeepStrictEqual(known, found));
			},
			onTyped: async (target, text) => {
				if (isSecret || !(await isPasswordField(target))) return;
				this.passwords.push(found);
				this.secrets.add(text);
			},
			unknownMethod: () =>
				createError("ERR_INVALID_ARGUMENT", {
					owner: `${this.kind} "${this.name}"`,
					...(call.kind === "check"
						? { method: "expect", argument: "matcher", expected: MATCHERS }
						: { method: "page", argument: "step", expected: ACTIONS }),
					received: `"${method}"`,
					hint: WAY_OUT,
				}),
		});
		const attempt = (inner: AbortSignal) =>
			runCall(call, contextOf(this.tabOf(session, inner)), ([first]) => {
				if (isSecret || TYPING.has(method)) note(first);
			});
		try {
			if (call.kind === "check" && !method) {
				const example = `expect(${call.element === undefined ? "" : '"..."'}).${call.element === undefined ? 'toHaveURL("/")' : "toBeVisible()"}.`;
				throw createError("ERR_NO_MATCHER", { description: `"${step.description}"`, example });
			}
			const value = retry
				? await runWithRetry(
						{ ...retry, predicate: (read) => this.callUser(step, "retry", () => retry.predicate(read)) },
						attempt,
						`${this.kind} "${this.name}" ${step.description}`,
						{ signal }
					)
				: await attempt(signal);
			if (isSecret) note(value);
			await this.executeHandlers(step, value);
			if (method === "toHaveURL" && !call.isNot) watch.confirm(page);
		} catch (error) {
			throw cleanError(error, this.cleaner(texts), isSecret);
		} finally {
			this.cleanStep(step, this.cleaner(texts));
		}
	}

	private async runOwnWork(step: Step, own: OwnWork, session: Session, outer: AbortSignal): Promise<void> {
		const { timeout, description, work } = own;
		const onLimit = () => createError("ERR_STEP_TIMEOUT", { ...this.place(), method: "run", description, timeout });
		const deadline = new Deadline(patience(timeout), onLimit, outer);
		const tab = this.tabOf(session, deadline.signal);
		// Cleaned first: the error that callUser() makes of it repeats its text
		const run = async () => {
			try {
				return await work(tab);
			} catch (error) {
				throw cleanError(error, this.cleaner());
			}
		};
		try {
			const value = await deadline.race(() => this.callUser(step, "function", run));
			deadline.release();
			await this.executeHandlers(step, value);
		} finally {
			deadline.end();
		}
	}

	private cleaner(more: Iterable<string> = []): Clean {
		return cleaner([...more, ...this.secrets]);
	}

	/** The functions of the user get the real values, but no text of a failure shows them */
	protected async executeHandler(handler: Handler, step: Step, payload: unknown): Promise<unknown> {
		try {
			return await this.executeCommonHandler(handler, step, payload);
		} catch (error) {
			throw cleanError(error, this.cleaner());
		} finally {
			this.cleanStep(step);
		}
	}

	private cleanStep(step: Step, clean = this.cleaner()): void {
		for (const assertion of step.metadata?.assertions ?? []) cleanAll(assertion, clean);
		cleanName(step, clean);
	}

	// ─── Hooks ───

	protected createHookMatcher({ params }: Step): (message: unknown) => boolean {
		if (params instanceof DialogParams) {
			return typedMatcher(
				["dialog"],
				(event) => event instanceof DialogEvent && (params.matcher?.(event.payload) ?? true)
			);
		}
		const { matcher } = params instanceof PageErrorParams ? params : {};
		return typedMatcher(
			["pageError"],
			(event) => event instanceof PageErrorEvent && (matcher?.(event.payload) ?? true)
		);
	}

	/** A hook that nothing calls is told */
	override async registerHook(step: Step, withPending?: boolean): Promise<Hook> {
		return Object.assign(await super.registerHook(step, withPending), { callCount: 0 });
	}

	/** Only the first hook that matches answers, those of the test case before those of init() */
	private async answer(dialog: Dialog, key: string | undefined): Promise<boolean> {
		const info = { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() };
		const event = new DialogEvent(info);
		const all = this.getAllHooks();
		const own = key === undefined ? [] : all.filter((hook) => hook.testCaseId === key);
		const hook = [...own, ...all.filter(({ persistent }) => persistent)].find((other) => this.matches(other, event));
		if (!hook || !(hook.step.params instanceof DialogParams)) return false;
		const { step, callCount = 0 } = hook;
		const { accept, text } = hook.step.params;
		hook.callCount = callCount + 1;
		try {
			await this.executeHandlers(step, info);
		} finally {
			// Always: the page stands still until then
			await (accept ? this.accept(dialog, step, text) : dialog.dismiss());
		}
		return true;
	}

	private async accept(dialog: Dialog, step: Step, text: unknown): Promise<void> {
		let answer: unknown;
		try {
			answer = await this.resolve(step, text, "accept");
		} catch (error) {
			await dialog.dismiss();
			throw error;
		}
		await dialog.accept(answer === undefined ? undefined : String(answer));
	}

	private takePageError(error: Error, key: string | undefined): boolean {
		const dispatch = this.dispatch(new PageErrorEvent(error), { testCaseId: key });
		void this.runHooks(dispatch, error);
		return dispatch.hooks.length > 0;
	}

	// ─── What has ended ───

	/** The core asks for them when the last step has ended, and waits for those that it gets */
	override runningHandlers(testCaseId?: string): ReadonlyArray<Promise<unknown>> {
		const session = this.sessions.get(testCaseId);
		if (session && !session.isSettled) {
			session.isSettled = true;
			void this.trackRunning(testCaseId, settle(session.page));
		}
		return super.runningHandlers(testCaseId);
	}

	/** The same for init(), whose end the core does not wait for */
	private async settleInit(): Promise<void> {
		const endsAt = performance.now() + INIT_LIMIT;
		for (;;) {
			const running = this.runningHandlers(undefined);
			const left = endsAt - performance.now();
			if (running.length === 0 || left <= 0) return;
			await withLimit(Promise.all(running), left, () => new Error("still running")).catch(() => {});
		}
	}

	getWarnings(testCaseId?: string): readonly TestWarning[] {
		const session = this.sessions.get(testCaseId);
		const clean = this.cleaner();
		return (session?.watch.warnings(session.page) ?? []).map(({ code, message, details }) => {
			cleanAll(details, clean);
			return { code, message: clean(message), details };
		});
	}

	async testCaseFailed(testCaseId: string): Promise<readonly ResultAttachment[]> {
		return this.filesOf(this.sessions.get(testCaseId), "testCaseFailed");
	}

	async initEnded({ failed }: { failed: boolean }): Promise<{ attachments: readonly ResultAttachment[] }> {
		const { browser } = this;
		const session = this.sessions.get(undefined);
		if (session) await this.settleInit();
		const attachments = failed ? await this.filesOf(session, "initEnded") : [];
		const reading = session?.context.storageState({ indexedDB: true });
		// The page may be the reason why init() has failed
		const storage = await (failed ? reading?.catch(() => undefined) : reading);
		if (this.browser === browser) this.storage = storage;
		return { attachments };
	}

	/** Its page would go on to send requests during the test cases. Until here it may have found something. */
	async closeInit(): Promise<{ warnings: readonly TestWarning[] }> {
		const warnings = this.getWarnings();
		await this.close(undefined);
		return { warnings };
	}

	async stopEnded(): Promise<{ warnings: readonly TestWarning[] }> {
		return { warnings: this.getWarnings() };
	}

	private async filesOf(session: Session | undefined, method: string): Promise<readonly ResultAttachment[]> {
		if (!session) return [];
		const { files, errors } = await makeFiles(session, this.options);
		if (errors.length > 0 && files.length === 0) throw errors[0];
		for (const error of errors) {
			const details = { module: `${this.kind} "${this.name}"`, method, reason: toError(error).message };
			session.watch.note(createWarning("WARN_MODULE_FAILED", details));
		}
		return files;
	}
}
