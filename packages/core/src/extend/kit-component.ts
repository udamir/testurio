/** Runs the description of defineComponent() on the hooks, waits and limits that all components have */

import { runAssertion } from "../components/base/assertion-runner";
import { BaseComponent } from "../components/base/base.component";
import type {
	ComponentAddresses,
	ComponentRole,
	ITestCaseContext,
	Lifetime,
	Component as RunningComponent,
	UnhandledError,
} from "../components/base/base.types";
import { stampMetadata } from "../components/base/base.utils";
import { UnexpectedMessages } from "../components/base/connection-traffic";
import type { StepContext } from "../components/base/dispatch.types";
import { CHANGES } from "../components/base/handler-types";
import type { Hook } from "../components/base/hook.types";
import { typedMatcher } from "../components/base/hook-index";
import { validationError } from "../components/base/payload-validation";
import type { Handler, Step, ValueOrFactory } from "../components/base/step.types";
import { shownOperation, stepLabel, stepOperation } from "../components/base/wait-message";
import { isObject } from "../errors/checks";
import { createError, type TestWarning } from "../errors/create-error";
import { addPlace, type TestPlace } from "../errors/place";
import type { ErrorDetails } from "../errors/render";
import { describeValue } from "../errors/shorten";
import type { ResultAttachment } from "../execution/execution.types";
import { Deadline, DRAIN_LIMIT, patience } from "../execution/time-limit";
import { toError } from "../utils";
import type { SchemaLike } from "../validation";
import type { Holder } from "./contract";
import { type EventPart, isEvent } from "./define";
import { stepsObject, watch } from "./entry";
import { Findings } from "./findings";
import { HIDDEN } from "./hide";
import { acting, hasPayload, isSecretStep, isSent, isUserFunction, known, listening, type Sent } from "./kit-params";
import { emitOf, fromOf, stepMaker } from "./kit-steps";
import { Life, lateFile, moduleName } from "./life";
import { LinkedThings, Receivers } from "./linked-things";
import { misfitOf } from "./schema-check";
import { REASON, withoutNames, withoutText } from "./secret";
import { ShownErrors } from "./shown-errors";
import { type ContextOwner, follow, lateFailure, StepWorks, slowWork } from "./tracked-works";
import { Tries } from "./tries";
import type { AnyDefinition, FailedTestCase, ModuleContext, Outcome, StepMaker, StepRun, TestCaseRef } from "./types";

type Id = string | undefined;
const WAIT_LIMIT = 5000;

export class KitComponent extends BaseComponent<unknown> {
	readonly role: ComponentRole;
	readonly lifetime: Lifetime;
	protected override readonly exclusiveHooks: boolean;
	/** These two only when the module has them, so that no time is kept for one that is not there */
	readonly testCaseFailed?: RunningComponent["testCaseFailed"];
	readonly stepsEnded?: RunningComponent["stepsEnded"];
	/** From the start to the stop of the component */
	private whole = new Life();
	/** One for each test case, and one for init() and stop() */
	private readonly lives = new Map<Id, Life>();
	private readonly made = new WeakMap<ITestCaseContext, unknown>();
	private readonly events = new Map<string, object>();
	/** The event that comes in now */
	private arriving?: EventPart;
	/** Events that came with a name. A hook without one gets none of them */
	private readonly cameWithName = new WeakSet<object>();
	/** What nobody has taken, with when it came: `whole` while start() ran, else the scenario */
	private readonly missed = new Map<string, object>();
	private readonly told = new WeakSet<Error>();
	private readonly links = new LinkedThings(() => this.lives.get(undefined));
	private readonly findings = new Findings(() => this.place());
	/** The scenario that uses the component now */
	private scenario = {};
	private readonly errors = new ShownErrors();
	/** The hook whose function has failed */
	private readonly failedIn = new WeakMap<Error, Step>();
	/** Where the errors of fail() came from */
	private readonly failures = new WeakMap<Error, TestPlace>();
	private readonly unexpected = new UnexpectedMessages();

	constructor(
		private readonly definition: AnyDefinition,
		private readonly holder: Holder
	) {
		super(definition.name);
		this.role = definition.role ?? "client";
		this.lifetime = definition.lifetime ?? "scenario";
		this.exclusiveHooks = this.role === "server" || this.role === "proxy";
		if (definition.testCaseFailed)
			this.testCaseFailed = (id, name) =>
				this.ask({ id, name }, "testCaseFailed", (known) => definition.testCaseFailed?.(known));
		if (definition.stepsEnded)
			this.stepsEnded = (id, failed, name) =>
				this.ask({ id, name }, "stepsEnded", (known) => definition.stepsEnded?.({ ...known, failed }));
	}
	override get kind(): string {
		return this.definition?.kind ?? "Component";
	}
	getAddresses(): ComponentAddresses {
		return this.definition.addresses?.(this.holder.started?.state) ?? {};
	}
	getResources(): readonly object[] {
		return this.definition.resources ?? [];
	}

	// ─── Steps ───

	createStepBuilder(context: ITestCaseContext): unknown {
		if (!this.made.has(context)) this.made.set(context, watch(stepsObject(this.definition.steps(this.maker(context)))));
		return this.made.get(context);
	}

	private life(id: Id, name = ""): Life {
		const known = this.lives.get(id);
		if (known) return known;
		const life = new Life(id === undefined ? undefined : { id, name });
		this.lives.set(id, life);
		return life;
	}

	private maker(context: ITestCaseContext): StepMaker<unknown, unknown> {
		const { testCaseId, testCaseName } = context;
		const life = this.life(testCaseId, testCaseName);
		this.unexpected.use(testCaseId);
		return stepMaker({ component: this, context, life, eventOf: (given, method) => this.eventOf(given, method) });
	}

	private eventOf(value: unknown, method: string): EventPart {
		if (!isEvent(value))
			throw createError("ERR_INVALID_ARGUMENT", {
				method,
				owner: `${this.kind} "${this.name}"`,
				argument: "event",
				expected: "what event() returns",
				received: describeValue(value),
			});
		this.checkEvent(value);
		return value;
	}

	async executeStep(step: Step, context: StepContext = {}): Promise<void> {
		if (step.mode === "hook") return;
		// Only a step of after() comes so far
		if (!this.holder.started)
			throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method: step.type });
		if (step.mode === "wait") {
			await this.awaitHook(this.hookOf(step), listening(step).timeout ?? WAIT_LIMIT, context);
		} else {
			await this.runAction(step, context);
		}
	}
	private async runAction(step: Step, context: StepContext): Promise<void> {
		const { run, hasResult, retry, timeout, schema } = acting(step);
		const isSecret = isSecretStep(step);
		const label = stepLabel(step);
		const limitError = () => createError("ERR_ACTION_TIMEOUT", { ...this.place(), method: label, timeout });
		const deadline = new Deadline(patience(timeout), limitError, context.signal);
		// Work that an action has only started goes on until the test case ends, so only a failure of the step ends it before
		const own = new AbortController();
		const signal = AbortSignal.any([own.signal, this.life(step.testCaseId).end.signal]);
		const works = step.testCaseId === undefined ? new StepWorks() : undefined;
		const owner: ContextOwner = { name: step.type, signal, works, secretStep: isSecret ? step : undefined };
		const tries = new Tries(step, {
			run: (files) => run(this.stepRun(step, owner, files)),
			schema,
			misfit: (value, cause) => this.misfit(step, value, cause, isSecret),
			signal,
		});
		const again = retry && {
			...retry,
			predicate: async (value: unknown) =>
				!tries.misfit && this.hiding(step, "retry", () => this.callUser(step, "retry", () => retry.predicate(value))),
		};
		try {
			const work = async () => {
				const value = await tries.all(again, `${this.kind}.${label}`, deadline.signal);
				if (works && !(await works.settle(own)))
					this.note(
						this.life(undefined),
						slowWork(moduleName(this), step.type, `within ${DRAIN_LIMIT} ms after its step`)
					);
				return value;
			};
			const result = await deadline.race(work).catch((error: unknown) => {
				const shown = this.errors.of(error, isSecret ? step : undefined);
				throw shown instanceof Error ? this.failureOf(this.life(step.testCaseId), shown) : shown;
			});
			deadline.release();
			if (!hasResult) return;
			stampMetadata(step, { response: isSecret ? HIDDEN : result });
			await this.executeHandlers(step, { payload: result });
		} catch (error) {
			own.abort(error);
			// One of them may have failed as well
			for (const work of works?.end() ?? []) this.track(this.life(undefined), work, owner);
			throw error;
		} finally {
			deadline.end();
			works?.end();
		}
	}
	private async showing(run: () => Promise<unknown>): Promise<void> {
		try {
			await run();
		} catch (error) {
			throw toError(this.errors.of(error));
		}
	}
	/** The value has another form than the schema says */
	private misfit(step: Step, value: unknown, cause: unknown, isSecret: boolean): unknown {
		const error = validationError(cause, value, {
			...this.place(),
			operation: shownOperation(step),
			direction: "result",
		});
		return isSecret ? withoutText(error, step, "check") : withoutNames(error);
	}

	private stepRun(step: Step, owner: ContextOwner, files: ResultAttachment[]): StepRun<unknown, unknown> {
		const life = this.life(step.testCaseId);
		const { scenario } = this;
		return {
			...this.context(life, owner),
			state: this.holder.started?.state,
			own: () => this.own(life),
			from: fromOf((event, name) => this.named(name, life, step, this.eventOf(event, "from").kind)),
			value: <T>(value: ValueOrFactory<T>) => this.hiding(step, "value", () => this.resolve(step, value, "value")),
			record: (data) => stampMetadata(step, isSecretStep(step) ? hideAll(data) : data),
			attach: (file) => {
				// Nobody asks a step of an earlier scenario for its files
				if (life.phase === "over" || this.findings.isReported || this.scenario !== scenario)
					this.note(life, lateFile(moduleName(this), step.type, file));
				else files.push(file);
			},
		};
	}

	// ─── Events ───

	private context(life: Life, owner: ContextOwner = { name: "testCase.open", signal: life.end.signal }): ModuleContext {
		return {
			emit: emitOf((event, message, from) => this.emit(life, this.eventOf(event, "emit"), message, from)),
			reject: (error, { event, from }) => {
				const shown = toError(this.errors.of(error, owner.secretStep));
				this.reject(life, shown, event && this.eventOf(event, "reject"), from);
			},
			warn: (code, message) =>
				this.note(life, { code, message: `${moduleName(this)}: ${message}`, details: { ...this.place() } }),
			fail: (error) => this.fail(life, toError(error), owner.secretStep),
			track: (work) => this.track(life, work, owner),
			signal: owner.signal,
			testCase: life.testCase,
		};
	}
	/** Nobody has to wait any longer in a test case that is broken */
	private fail(life: Life, given: Error, secretStep?: Step): void {
		const error = this.failureOf(life, toError(this.errors.of(given, secretStep)));
		if (this.told.has(given) || this.told.has(error)) return;
		const id = life.testCase?.id;
		this.failures.set(error, { testCase: life.testCase?.name, componentType: this.kind, component: this.name });
		this.trackUnhandledError(error, id);
		for (const hook of this.openWaits(id)) this.rejectHook(hook, error);
	}
	private failureOf(life: Life, error: Error): Error {
		return this.errors.once(life.testCase ? life : this.scenario, error);
	}
	private track(life: Life, work: Promise<unknown>, owner: ContextOwner): void {
		if (owner.works?.add(work)) return;
		const ended = follow(life, work, owner, (error, isFailure) => {
			if (isFailure) this.fail(life, toError(error), owner.secretStep);
			else this.note(life, lateFailure(moduleName(this), owner.name, this.errors.of(error, owner.secretStep)));
		});
		if (life.testCase) this.trackRunning(life.testCase.id, ended);
	}
	/** Ends waits for one event or for one thing, and nothing else */
	private reject({ testCase }: Life, error: Error, event?: EventPart, from?: object): void {
		if (!event && !from)
			throw createError("ERR_INVALID_ARGUMENT", {
				method: "reject",
				owner: moduleName(this),
				argument: "which",
				expected: "an object with event or from",
				received: "neither of them",
			});
		if (from) this.links.end(from);
		for (const hook of this.openWaits(testCase?.id)) {
			const { event: waited, options } = listening(hook.step);
			if (event && (waited.root !== event.root || (event.operation ?? waited.operation) !== waited.operation)) continue;
			const thing =
				typeof options.from === "string" ? this.links.find(options.from, this.life(hook.testCaseId)) : options.from;
			if (!from || (thing === from && !this.isForNext(hook))) this.rejectHook(hook, error);
		}
	}
	/** Whether a wait before it still has to give its name to another thing: connected("a"), …, connected("a"), message("a") */
	private isForNext({ step, testCaseId }: Hook): boolean {
		const { from } = listening(step).options;
		const { steps } = this.life(testCaseId);
		const open = this.openWaits(testCaseId).map((hook) => hook.step);
		return steps.slice(0, steps.indexOf(step)).some((one) => open.includes(one) && listening(one).options.as === from);
	}
	private note(life: Life, warning: TestWarning): void {
		this.findings.warn(life, warning);
	}
	protected override trackUnhandledError(error: Error, id?: string): void {
		if (this.findings.add(error, id, id && this.lives.get(id)?.testCase?.name)) super.trackUnhandledError(error, id);
	}
	private openWaits(id: Id): Hook[] {
		return [...this.hooks].filter(
			(hook) => hook.pending && !hook.resolved && !hook.taken && (id === undefined || hook.testCaseId === id)
		);
	}
	override getUnhandledErrorEntries(): readonly UnhandledError[] {
		return super.getUnhandledErrorEntries().map((entry) => ({ ...entry, step: this.failedIn.get(entry.error) }));
	}
	/** Two events with one name in the messages, for example because event() is called in steps() */
	private checkEvent({ kind, root }: EventPart): void {
		const known = this.events.get(kind) ?? root;
		if (known !== root) throw createError("ERR_EVENT_TWICE", { ...this.place(), event: kind });
		this.events.set(kind, root);
	}

	private async emit(
		life: Life,
		event: EventPart,
		payload: unknown,
		from?: object
	): Promise<Outcome<unknown, unknown>> {
		const { kind, operation: name, options } = event;
		const operation = name ?? kind;
		const sent: Sent = { type: operation, payload, event, from };
		// What a test case has named belongs to it, also when start() emits it
		const id = life.testCase?.id ?? this.links.ownerOf(from)?.testCase?.id;
		const receivers = new Receivers();
		this.arriving = event;
		if (name !== undefined) this.cameWithName.add(event.root);
		const found = this.dispatch(sent, {
			testCaseId: id,
			proxy: this.role !== "server",
			// What start() emits. In a server two test cases that take it are ERR_OVERLAPPING_MOCK
			isForAll: id === undefined,
			accepts: (hook) => this.accepts(hook, sent, receivers),
		});
		if (found.overlap) throw this.known(found.overlap);
		// In a mock server only an answer or a drop() decides. Without one the first transform() still changes what goes on.
		const deciding =
			found.deciding ?? found.hooks.find(({ step }) => step.handlers.some(({ type }) => CHANGES.has(type)));
		// A mock server is only there for the test, so a message that no hook wants is worth a warning. An event without
		// a name, for example a connection, is none
		if (found.hooks.length === 0 && this.role === "server" && name !== undefined)
			this.unexpected.note(kind, operation, [...this.hooks.candidates(operation)], id);
		if (found.hooks.length === 0 && id === undefined) this.noteMissed(arrivalKey(kind, operation));
		const shown = options.secret ? HIDDEN : payload;
		for (const hook of found.hooks) {
			this.links.name(listening(hook.step).options.as, from, this.life(hook.testCaseId));
			stampMetadata(hook.step, { message: shown });
		}
		// It tells its error itself
		const misfit = this.checkSchema(sent, found.hooks, id);
		if (misfit) throw misfit;
		try {
			const result = await this.runHooks({ ...found, deciding }, sent, { runWait: true });
			if (result.decision === "answer")
				for (const { step } of found.hooks) stampMetadata(step, { response: options.secret ? HIDDEN : result.answer });
			const hasFailed = result.failed === true;
			if (result.decision === "answer") return { kind: "answer", answer: result.answer, hasFailed };
			if (result.decision === "drop") return { kind: "drop", hasFailed };
			return { kind: "pass", message: result.message.payload, isTaken: found.hooks.length > 0, hasFailed };
		} catch (reason) {
			const error = this.known(toError(reason));
			if (!deciding?.pending) this.trackUnhandledError(error, deciding ? deciding.testCaseId : id);
			throw error;
		}
	}
	/** The module may give it to fail(), because it cannot know who has told it */
	private known(error: Error): Error {
		this.told.add(error);
		return error;
	}

	/** An event is told by its kind and name, as in "waited for", so a response is no second request */
	protected override noteArrival(type: string, id: Id, payload: unknown): void {
		const { kind, operation, options } = this.arriving ?? { kind: type, options: {} };
		super.noteArrival(
			arrivalKey(kind, type),
			id,
			options.secret ? undefined : payload,
			undefined,
			operation === undefined ? kind : `${kind} "${type}"`
		);
	}
	protected override noteTaken(hook: Hook, type: string | undefined, arrivedAt?: number): void {
		super.noteTaken(hook, type && arrivalKey(listening(hook.step).event.kind, type), arrivedAt);
	}
	protected override waitedNames(step: Step): readonly string[] | undefined {
		if (step.mode === "action") return undefined;
		const { kind, operation = kind } = listening(step).event;
		return [arrivalKey(kind, operation)];
	}
	private noteMissed(key: string): void {
		if (this.missed.get(key) !== this.whole) this.missed.set(key, this.holder.started ? this.scenario : this.whole);
	}
	/** Not for what came in an earlier scenario of a kept component, unless start() has emitted it */
	protected override waitHint(step: Step): string | undefined {
		const { kind, operation = kind } = listening(step).event;
		const when = this.missed.get(arrivalKey(kind, operation));
		if (when !== this.whole && when !== this.scenario) return undefined;
		return `${operation === kind ? kind : `${kind} "${operation}"`} came before this test case began, and a test case gets only what comes later. Let one of its steps cause it, or let the module offer it again in hooksReady().`;
	}
	/** @internal */
	override describeWait(step: Step, steps?: readonly Step[]): ErrorDetails | undefined {
		const details = super.describeWait(step, steps);
		if (!details || step.mode === "action") return details;
		const { kind, operation, root } = listening(step).event;
		if (operation !== undefined || !this.cameWithName.has(root) || details.arrived === "nothing") return details;
		return {
			...details,
			arrived: `${details.arrived}. ${stepLabel(step)} gets "${kind}" only when it has no name, see of()`,
		};
	}
	protected override acceptedBy<T>(hook: Hook, matcher: (value: T) => unknown, value: T): boolean {
		const isSecret = isSecretStep(hook.step);
		const quiet = () => {
			try {
				return matcher(value);
			} catch (error) {
				throw isSecret ? new Error(REASON) : withoutNames(error);
			}
		};
		return super.acceptedBy<unknown>(hook, quiet, isSecret ? { payload: HIDDEN } : value);
	}

	private accepts(hook: Hook, sent: Sent, receivers: Receivers): boolean {
		const { event, options } = listening(hook.step);
		const { testCaseId, step } = hook;
		if (event.root !== sent.event.root) return false;
		if (!this.links.accepts(options, sent.from, this.life(testCaseId))) return false;
		return options.as === undefined || receivers.take(testCaseId, step.mode, () => this.matches(hook, sent));
	}

	// ─── Names ───

	private checkName(name: string, life: Life, step: Step, what?: string): void {
		const steps = [...new Set([this.lives.get(undefined), life])].flatMap((one) => one?.steps ?? []);
		const names = new Set(steps.flatMap((one) => (one.mode === "action" ? [] : (listening(one).options.as ?? []))));
		if (names.has(name)) return;
		const known = names.size > 0 ? [...names] : "none";
		throw createError("ERR_NAME_UNKNOWN", { ...this.place(), name, what, method: stepLabel(step), names: known });
	}
	private async named(name: string, life: Life, step: Step, what: string): Promise<object> {
		if (life.phase !== "open") throw this.endedError(life, "from");
		this.checkName(name, life, step, what);
		return this.links.get(name, life, () =>
			createError("ERR_NOT_CONNECTED", {
				...this.place(),
				method: step.type,
				operation: name,
				hint: `let a step before it cause the ${what} that gets the name "${name}".`,
			})
		);
	}

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		const { event, options } = listening(step);
		const { kind, operation = kind, is } = event;
		const isMatch = (message: unknown) => {
			const sent = known(message, isSent);
			if (is ? !is(sent.from ?? {}, sent.type) : sent.type !== operation) return false;
			return options.matcher?.(sent.payload) ?? true;
		};
		return is ? isMatch : typedMatcher([operation], isMatch);
	}

	// ─── Schemas ───

	override lookupSchema(operation: string, kind: string): SchemaLike | undefined {
		return this.definition.schema?.({ kind, operation });
	}
	/** Which operation it is about is known from the hooks that take it. `id`: the test case that the event belongs to, when that is known */
	private checkSchema(sent: Sent, hooks: readonly Hook[], id: Id): Error | undefined {
		const { type } = sent;
		const { kind } = sent.event;
		if (!this.definition.schema) return undefined;
		const operations = new Set(hooks.length > 0 ? hooks.map(({ step }) => stepOperation(step) ?? type) : [type]);
		for (const operation of operations) {
			const misfit = misfitOf(sent, { operation, schema: this.lookupSchema(operation, kind), place: this.place() });
			if (!misfit) continue;
			const error = this.known(misfit);
			if (hooks[0]) this.failedIn.set(error, hooks[0].step);
			for (const hook of hooks)
				if (hook.pending) this.failWait(hook, error);
				else this.trackUnhandledError(error, hook.testCaseId ?? id);
			if (hooks.length === 0) this.trackUnhandledError(error, id);
			return error;
		}
		return undefined;
	}

	/** The function of the test may repeat the value in its error */
	private async hiding<T>(step: Step, name: string, run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (reason) {
			const error = isSecretStep(step) ? withoutText(reason, step, name) : withoutNames(reason);
			if (step.mode === "hook" && error instanceof Error) this.failedIn.set(error, step);
			throw error;
		}
	}
	protected async executeHandler(handler: Handler, step: Step, message: unknown): Promise<unknown> {
		const result = await this.hiding(step, handler.type, () => this.runHandler(handler, step, message));
		// The types refuse it, JavaScript does not. The other side would get nothing, and the test would pass
		const isLost =
			handler.type === "transform" &&
			known(result, hasPayload).payload === undefined &&
			known(message, hasPayload).payload !== undefined;
		if (!isLost) return result;
		const operation = shownOperation(step) ?? step.type;
		const error = createError("ERR_INVALID_ANSWER", {
			...this.place(),
			method: "transform",
			operation,
			received: "undefined",
			expected: "the message, or drop() to stop it",
		});
		if (step.mode === "hook") this.failedIn.set(error, step);
		throw error;
	}
	private async runHandler(handler: Handler, step: Step, message: unknown): Promise<unknown> {
		const current = known(message, hasPayload);
		const { payload } = current;
		if (handler.type === "assert") return runAssertion(step, handler, payload, isSecretStep(step));
		if (handler.answers) {
			const make = known(isObject(handler.params) ? handler.params.handler : undefined, isUserFunction);
			return this.callUser(step, handler.type, () => make(payload));
		}
		const result = await this.executeCommonHandler(handler, step, payload, this.endOf(step.testCaseId));
		return handler.type === "transform" ? { ...current, payload: result } : undefined;
	}

	// ─── Life ───

	override async registerHook(step: Step): Promise<Hook> {
		this.unexpected.hooksOf(step.testCaseId);
		const { from } = listening(step).options;
		if (typeof from === "string") this.checkName(from, this.life(step.testCaseId), step);
		const hook = await super.registerHook(step, step.mode === "wait");
		// So that one that gets nothing is told, also when no function of the test is in its chain
		hook.callCount = 0;
		return hook;
	}
	async afterHooksRegistered(id?: string): Promise<void> {
		const life = this.lives.get(id);
		if (!life || !this.definition.hooksReady) return;
		const events = life.steps.filter(({ mode }) => mode !== "action").map((step) => listening(step).event);
		const operations = [...new Set(events.map(({ kind, operation = kind }) => operation))];
		if (operations.length === 0) return;
		await this.definition.hooksReady({ state: this.holder.started?.state, own: () => this.own(life), operations });
	}
	/** @param method - That came too late. Without it: the reason of `signal` */
	private endedError({ testCase }: Life, method?: string): Error {
		const subject = testCase ? `test case "${testCase.name}"` : "the scenario";
		return createError("ERR_TEST_CASE_ENDED", {
			...this.place(),
			what: method && `${method}() came after`,
			subject,
		});
	}

	private async own(life: Life): Promise<unknown> {
		if (life.phase !== "open") throw this.endedError(life, "own");
		life.opening ??= (async () => {
			const state = this.holder.started?.state;
			const own = await this.definition.testCase?.open({ state, ...this.context(life) });
			life.opened = { own, state };
			return own;
		})();
		return life.opening;
	}
	/** Also closes a part that opens late */
	private async closePart(life: Life): Promise<void> {
		const { opening } = life;
		life.opening = undefined;
		if (!opening) return;
		await opening.catch(() => {});
		const { opened } = life;
		life.opened = undefined;
		if (opened) await this.definition.testCase?.close?.(opened.own, opened.state);
	}
	private async endLife(id: Id): Promise<void> {
		const life = this.lives.get(id);
		if (life?.phase !== "open") return;
		life.phase = "closing";
		if (life.testCase) {
			const methods = new Set([...life.works].map(({ method }) => method));
			for (const method of methods) this.note(life, slowWork(moduleName(this), method, "with the test case"));
			for (const work of life.works) work.isTold = true;
		}
		life.end.abort(this.endedError(life));
		try {
			await this.closePart(life);
		} catch (error) {
			const shown = toError(this.errors.of(error));
			// Nobody waits for it any more
			if (life.phase !== "closing") this.trackUnhandledError(shown, id);
			throw shown;
		}
	}

	protected async doStart(): Promise<void> {
		this.begin();
		this.whole = new Life();
		await this.showing(async () => {
			this.holder.started = {
				state: await this.definition.start?.(
					this.context(this.whole, { name: "start", signal: this.whole.end.signal })
				),
			};
			await this.afterHooksRegistered();
		});
	}
	/** Another scenario begins to use it */
	async resume(): Promise<void> {
		this.begin();
		await this.showing(async () => this.definition.resume?.(this.holder.started?.state));
	}
	private begin(): void {
		this.scenario = {};
		this.findings.begin();
	}
	protected async doStop(): Promise<void> {
		this.whole.end.abort(this.endedError(this.whole));
		const outcomes = await Promise.allSettled([...this.lives.keys()].map((id) => this.endLife(id)));
		this.forgetCommon();
		// The same component may be in the next scenario
		await super.clearHooks();
		const { started } = this.holder;
		this.holder.started = undefined;
		this.holder.hasStopped = true;
		if (started) await this.showing(async () => this.definition.stop?.(started.state));
		for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
	}
	override async clearHooks(id?: string): Promise<void> {
		await super.clearHooks(id);
		this.unexpected.end(id);
		await Promise.all((id === undefined ? [...this.lives.keys()] : [id]).map((key) => this.endLife(key)));
		if (id === undefined) this.forgetCommon();
	}
	/** Of init() and stop(). A test case needs its own until endTestCase(), also when the component stops before that */
	private forgetCommon(): void {
		this.lives.delete(undefined);
	}
	/** Gives the files of the module. A test case without a step of this component has no life until now */
	private async ask(
		testCase: TestCaseRef,
		method: string,
		call: (known: FailedTestCase & { state: unknown; own: unknown }) => unknown
	): Promise<readonly ResultAttachment[]> {
		const life = this.life(testCase.id, testCase.name);
		const files: ResultAttachment[] = [];
		let hasEnded = false;
		const attach = (file: ResultAttachment) => {
			if (hasEnded) this.note(life, lateFile(moduleName(this), method, file));
			else files.push(file);
		};
		const { warn } = this.context(life);
		const { state } = this.holder.started ?? {};
		try {
			await call({ testCase, attach, warn, state, own: life.opened?.own });
		} finally {
			hasEnded = true;
		}
		return files;
	}
	getWarnings(id: string): readonly TestWarning[] {
		const { warnings = [] } = this.lives.get(id) ?? {};
		this.findings.noteTold(warnings);
		return [...this.unexpected.warnings(id, this.place()), ...warnings];
	}
	endTestCase(id: string): void {
		const life = this.lives.get(id);
		if (!life) return;
		life.phase = "over";
		this.findings.end(id, life.testCase?.name);
		this.lives.delete(id);
	}
	noteTold(errors: readonly Error[]): void {
		this.findings.noteTold(errors);
		// Not before that, because a step that the error has ended knows its place better
		for (const error of errors) {
			const place = this.failures.get(error);
			if (place) addPlace(error, place);
		}
	}
	takeUntold(): readonly TestWarning[] {
		return this.findings.take();
	}
}
const arrivalKey = (kind: string, name: string) => `${kind} ${name}`;

const hideAll = (data: object): object => Object.fromEntries(Object.keys(data).map((name) => [name, HIDDEN]));
