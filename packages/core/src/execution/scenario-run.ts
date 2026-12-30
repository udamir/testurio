/**
 * One run of a scenario: init(), test cases, stop() and the components around them.
 */

import type { Component, PhaseReport, UnhandledError } from "../components/base/base.types";
import { findKeptTarget, findProxyLoop } from "../components/base/component-roles";
import type { WarningCode } from "../errors/catalogue";
import { createError, createWarning, type TestWarning } from "../errors/create-error";
import { addPlace } from "../errors/place";
import { TesturioError } from "../errors/testurio-error";
import { resolveComponent } from "../extend/contract";
import { type FromModule, moduleFailed, moduleName, presentFiles, SharedLimit, takeStepFiles } from "../extend/life";
import type { EventRef, TestCaseEventRef, TestReporter } from "../recording/reporter";
import { ReporterQueue } from "../recording/reporter-queue";
import { toError } from "../utils";
import { callDeclaration, type StepDeclaration } from "./argument-checks";
import { ComponentPool } from "./component-pool";
import type { ResultAttachment, TestCaseResult, TestResult, TestStepResult, TestStepStart } from "./execution.types";
import { type HandlerWatch, isThenable } from "./handler-watch";
import { runInContext } from "./run-context";
import { StepRun } from "./step-executor";
import { stepName } from "./step-names";
import type { TestCase } from "./test-case";
import { TestCaseBuilder } from "./test-case-builder";
import { brokenResult, TestCaseRun } from "./test-case-run";
import { type DescribedError, describeError, errorText, joinTexts, plainMessage } from "./test-failure";
import { composeResult } from "./test-result";
import type { TestScenarioConfig } from "./test-scenario";
import { DEFAULT_STOP_TIMEOUT, Deadline, limitAfterCancel } from "./time-limit";
import { UnhandledErrors } from "./unhandled-errors";
import { unusedHooks } from "./unused-hooks";

/** What a run takes from its scenario. Later changes of the scenario apply to the next run. */
export interface ScenarioParts {
	/** The TestScenario object */
	scenario: object;
	id: string;
	config: TestScenarioConfig;
	init: readonly StepDeclaration[];
	stop: readonly StepDeclaration[];
	reporters: readonly TestReporter[];
	/** Called before a component with lifetime "run" starts. The returned error fails the start */
	checkKept?: (component: Component) => Error | undefined;
	/** Called like the method of a reporter with this name */
	onError?: (error: Error) => void;
}

/** For one test case of a session. The callbacks get the steps of this execution only; their errors are warnings. */
export interface SessionRunOptions {
	/** Cancels this test case: its after() steps still run */
	signal?: AbortSignal;
	onStepStart?: (step: TestStepStart) => void;
	onStepComplete?: (step: TestStepResult) => void;
}

/** Not for `failOnWarnings`: the test does not depend on its reporters, and a file of a good init() is no mistake */
const HARMLESS: ReadonlySet<WarningCode> = new Set<WarningCode>(["WARN_REPORTER_FAILED", "WARN_FILE_NOT_SHOWN"]);

interface ModuleFailure extends FromModule {
	cause: unknown;
}

function errorsOf(unhandled: UnhandledErrors): Set<unknown> {
	return new Set(unhandled.collect().map(({ error }) => error));
}

function checkRoutes(components: Iterable<Component>): void {
	const all = [...components];
	const error = findProxyLoop(all) ?? findKeptTarget(all);
	if (error) throw error;
}

function notShown({ module, method, file: { name, path } }: FromModule & { file: ResultAttachment }): TestWarning {
	return createWarning("WARN_FILE_NOT_SHOWN", { module, method, name, path });
}

export class ScenarioRun {
	private readonly startTime = Date.now();
	private readonly warnings: TestWarning[] = [];
	/** Errors outside of the test cases */
	private readonly errors: DescribedError[] = [];
	/** Components of the scenario and those that init() and stop() added, by name */
	private readonly components: Map<string, Component>;
	private readonly pool: ComponentPool;
	private readonly stopTimeout: number;
	private readonly reporters: ReporterQueue;
	private readonly ref: EventRef;
	private initRun?: StepRun;
	private stopRun?: StepRun;
	/** Also those that only one test case uses */
	private readonly used = new Set<Component>();
	/** Files of init(), for the test cases that it breaks */
	private readonly initFiles: Array<FromModule & { file: ResultAttachment }> = [];
	private areInitFilesShown = false;
	/** Keeps the test cases from running */
	private startError?: DescribedError;
	private readonly results: TestCaseResult[] = [];
	private readonly cancelled = new AbortController();
	private isStarted = false;
	/** Callbacks of the runner that have failed */
	private readonly failedCallbacks = new Set<string>();

	constructor(private readonly parts: ScenarioParts) {
		const { id, config, reporters, scenario, checkKept } = parts;
		this.components = new Map(
			(config.components ?? []).map((given) => {
				const { component } = resolveComponent(given);
				return [component.name, component];
			})
		);
		this.stopTimeout = config.stopTimeout ?? DEFAULT_STOP_TIMEOUT;
		this.pool = new ComponentPool(config.name, this.stopTimeout, checkKept);
		this.ref = { scenario: { id, name: config.name } };
		this.reporters = new ReporterQueue(reporters, this.warnings, (place, call) =>
			runInContext({ scenario, place }, call)
		);
	}

	/** @param groups - The test cases of a group run one after another, the groups at the same time */
	async run(groups: ReadonlyArray<readonly TestCase[]>): Promise<TestResult> {
		this.checkTestCases(groups.flat());
		await this.open();
		const { startError } = this;
		const results = startError
			? groups.flat().map((testCase) => this.reportBroken(testCase, startError))
			: (await Promise.all(groups.map((group) => this.runGroup(group)))).flat();
		return this.close(results);
	}

	/** Start the components and run init(). Returns the error that keeps the test cases from running. */
	async open(): Promise<Error | undefined> {
		this.reporters.send("onStart", { name: this.parts.config.name, startTime: this.startTime, ...this.ref });
		this.startError = await this.start();
		return this.startError?.error;
	}

	/** One test case after `open()`; after a failed start it is broken. Never rejects. */
	async runOne(testCase: TestCase, options?: SessionRunOptions): Promise<TestCaseResult> {
		const result = this.startError
			? this.reportBroken(testCase, this.startError)
			: await this.runTestCase(testCase, options);
		this.results.push(result);
		return result;
	}

	/** End the test cases that run and give the start and the cleanup less time */
	cancel(reason: Error = new Error("The run was cancelled.")): void {
		this.cancelled.abort(reason);
	}

	/** Run stop() and stop the components, needed after every `open()`. Default results: those of `runOne()`. */
	async close(results: TestCaseResult[] = this.results): Promise<TestResult> {
		// After a cancel nobody had the time to use them
		if (this.initRun && !this.cancelled.signal.aborted)
			this.warnings.push(...unusedHooks(this.initRun, this.startError && 0));
		for (const error of await this.stop()) this.fail(error);
		// Of stop(), and what steps of init() have attached since then
		const left = [this.initRun, this.stopRun].flatMap((run) => takeStepFiles(run?.steps ?? [], this.warnings));
		for (const component of new Set([...this.components.values(), ...this.used])) {
			this.warnings.push(...(component.takeUntold?.() ?? []));
		}
		this.warnings.push(...[...(this.areInitFilesShown ? [] : this.initFiles), ...left].map(notShown));

		const result = this.compose(results);
		this.reporters.send("onComplete", { ...result, ...this.ref });
		await this.reporters.settled();
		return result;
	}

	/** The result of a run that was never opened. No reporter hears of it. */
	closeUnopened(): TestResult {
		return this.compose([]);
	}

	private checkTestCases(testCases: readonly TestCase[]): void {
		if (testCases.length === 0) {
			const subject = `run() of scenario "${this.parts.config.name}"`;
			this.warnings.push(createWarning("WARN_NO_STEPS", { subject, missing: "test cases" }));
		}
		const counts = new Map<string, number>();
		for (const { name } of testCases) counts.set(name, (counts.get(name) ?? 0) + 1);
		for (const [testCase, count] of counts) {
			if (count > 1) this.warnings.push(createWarning("WARN_DUPLICATE_TEST_NAME", { testCase, count }));
		}
	}

	// ─── Start and stop ───

	/** Returns the error that keeps the test cases from running */
	private async start(): Promise<DescribedError | undefined> {
		const deadline = this.afterCancel();
		try {
			await this.startComponents(deadline);
			await this.runInit();
			return undefined;
		} catch (error) {
			return this.fail(error);
		} finally {
			deadline.end();
		}
	}

	/** Never ends without a cancel. Aborts nothing: the hooks of init() are needed for the cleanup as well. */
	private afterCancel(): Deadline {
		const limit = limitAfterCancel(this.parts.config.timeout, this.stopTimeout);
		const error = () => new Error(`no answer within ${limit} ms after the cancel`);
		const deadline = new Deadline(undefined, error);
		deadline.shortenAfter(this.cancelled.signal, limit, error);
		return deadline;
	}

	private fail(error: unknown): DescribedError {
		const described = describeError(error);
		this.errors.push(described);
		this.reporters.send("onError", described.error, this.ref);
		this.parts.onError?.(described.error);
		return described;
	}

	private async startComponents(deadline: Deadline): Promise<void> {
		this.pool.claim(this.components.values());
		if (this.parts.init.length > 0) {
			const builder = this.createBuilder(this.components, "init");
			const [error] = this.declare("init", builder);
			if (error) throw error;
			this.initRun = this.createStepRun(builder, "init", deadline);
			// Before the start of a server, so that no request comes too early for its mock
			await this.initRun.registerHooks();
			this.throwStepError(this.initRun);
		}
		checkRoutes(this.components.values());

		const errors = await this.pool.start(this.components.values(), deadline);
		if (errors.length === 0) {
			// Now the addresses are known that a function chooses
			checkRoutes(this.components.values());
			this.isStarted = true;
			return;
		}
		for (const error of errors.slice(1)) this.fail(error);
		throw errors[0];
	}

	/** The action steps of init() */
	private async runInit(): Promise<void> {
		const { initRun } = this;
		if (!initRun) return;
		const unhandled = new UnhandledErrors([...this.components.values()]);
		await initRun.execute();
		initRun.keepHooks();
		const noticed = unhandled.collect();
		this.initFiles.push(...takeStepFiles(initRun.steps, this.warnings));
		const failures = await this.endInit(initRun.hasFailed || unhandled.certain().length > 0, unhandled);

		// The client behind a proxy may have expected an ending meanwhile
		const left = errorsOf(unhandled);
		const outside = noticed.find(({ error }) => left.has(error));
		// The error of init() itself comes first
		const [failedStep] = this.stepErrors(initRun, "init");
		const own = failedStep ?? (outside && this.hookError("init", initRun, outside));
		if (outside) this.noteTold([outside]);
		const [first] = own ? [] : failures.splice(0, 1);
		this.warnings.push(...failures.map(({ module, method, cause }) => moduleFailed(module, method, cause)));
		if (own) throw own;
		if (first) throw this.phaseError("init", `${first.method}() of ${first.module}`, first.cause);
	}

	/**
	 * Tell the components that init() has ended, and let them close what only init() needed.
	 *
	 * @param unhandled - Errors that components report meanwhile count like those that they throw
	 * @returns What the components have thrown and reported
	 */
	private async endInit(failed: boolean, unhandled: UnhandledErrors): Promise<ModuleFailure[]> {
		// After a cancel the cleanup begins at once
		if (this.cancelled.signal.aborted) return [];
		const components = [...this.components.values()];
		const known = errorsOf(unhandled);
		const failures: Array<ModuleFailure & { isReported: boolean }> = [];
		const add = (component: Component, method: string, cause: unknown, isReported: boolean) => {
			known.add(cause);
			failures.push({ module: moduleName(component), method, cause, isReported });
		};
		// All at once, so that one that hangs takes no time from the others
		const ask = async <T>(method: string, call: (component: Component) => Promise<T>): Promise<T[]> => {
			const outcomes = await Promise.allSettled(components.map(call));
			for (const [index, outcome] of outcomes.entries()) {
				if (outcome.status === "rejected") add(components[index], method, outcome.reason, false);
			}
			for (const { component, error } of unhandled.collect()) {
				if (!known.has(error)) add(component, method, error, true);
			}
			return outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []));
		};

		const limit = new SharedLimit(this.stopTimeout);
		// The name that the author of a module knows
		const method = "stepsEnded";
		const reports = await ask(method, async (component) => {
			const report = await limit.run(async () => component.initEnded?.({ failed }));
			const module = moduleName(component);
			return { module, found: report?.warnings ?? [], ...presentFiles(module, method, report?.attachments) };
		});
		for (const { module, files, warnings, found } of reports) {
			this.initFiles.push(...files.map((file) => ({ module, method, file })));
			this.warnings.push(...warnings, ...found);
		}
		const closed = await ask("close", (component) => this.closeInitOf(component));
		this.warnings.push(...closed.flatMap((report) => report?.warnings ?? []));

		const left = errorsOf(unhandled);
		return failures.filter(({ cause, isReported }) => !isReported || left.has(cause));
	}

	private async closeInitOf(component: Component): Promise<PhaseReport | undefined> {
		const deadline = new Deadline(this.stopTimeout, () => new Error(`no answer within ${this.stopTimeout} ms`));
		try {
			return (await deadline.race(async () => component.closeInit?.(deadline.signal))) ?? undefined;
		} finally {
			deadline.end();
		}
	}

	private throwStepError(run: StepRun): void {
		const [error] = this.stepErrors(run, "init");
		if (error) throw error;
	}

	/** Runs stop() if the components have started, and always stops them */
	private async stop(): Promise<Error[]> {
		const errors = this.isStarted ? await this.runStop() : [];
		errors.push(...(await this.pool.end()));
		this.initRun?.end();
		return errors;
	}

	private async runStop(): Promise<Error[]> {
		const before = new Set(this.components.values());
		const builder = this.createBuilder(this.components, "stop");
		const errors = this.declare("stop", builder);
		const added = [...this.components.values()].filter((component) => !before.has(component));
		const deadline = this.afterCancel();
		try {
			errors.push(...(await this.pool.start(added, deadline)));
		} finally {
			deadline.end();
		}

		const unhandled = new UnhandledErrors([...this.components.values()]);
		const run = this.createStepRun(builder, "stop");
		this.stopRun = run;
		await run.registerHooks();
		await run.execute();
		await run.drain();
		if (!this.cancelled.signal.aborted) this.warnings.push(...(await this.endStop()));
		run.end();
		errors.push(...this.stepErrors(run, "stop"));
		const outside = unhandled.collect();
		this.noteTold(outside);
		errors.push(...outside.map((entry) => this.hookError("stop", run, entry)));
		return errors;
	}

	private async endStop(): Promise<TestWarning[]> {
		const limit = new SharedLimit(this.stopTimeout);
		const reports = [...this.components.values()].map(async (component) => {
			if (!component.stopEnded || !component.isStarted()) return [];
			try {
				return (await limit.run(async () => component.stopEnded?.()))?.warnings ?? [];
			} catch (error) {
				return [moduleFailed(moduleName(component), "stopEnded", error)];
			}
		});
		return (await Promise.all(reports)).flat();
	}

	private createBuilder(components: Map<string, Component>, phase: "init" | "stop"): TestCaseBuilder {
		const builder = new TestCaseBuilder(components);
		builder.setPhase(phase);
		return builder;
	}

	/** Declare the steps of all functions; those from before an error are kept */
	private declare(phase: "init" | "stop", builder: TestCaseBuilder): Error[] {
		const errors: Error[] = [];
		for (const declaration of this.parts[phase]) {
			try {
				callDeclaration(phase, this.parts.config.name, declaration, builder);
			} catch (error) {
				errors.push(
					error instanceof TesturioError
						? addPlace(error, { stepName: `${phase}()` })
						: this.phaseError(phase, "the function given to it", error)
				);
			}
		}
		builder.seal(() => {});
		return errors;
	}

	/** @param waitLimit - Its end gives up the step that runs, but leaves the hooks */
	private createStepRun(builder: TestCaseBuilder, phase: "init" | "stop", waitLimit?: Deadline): StepRun {
		return new StepRun(builder.getSteps(), {
			phase,
			scenario: this.parts.scenario,
			timeout: this.parts.config.timeout,
			stopTimeout: this.stopTimeout,
			abortSignal: phase === "stop" ? this.cancelled.signal : undefined,
			waitLimit,
			failFast: phase === "init",
			locate: (step) => builder.locate(step),
		});
	}

	private stepErrors(run: StepRun, phase: "init" | "stop"): Error[] {
		return run.results.flatMap(({ failure, error }, index) => {
			if (!failure || !error) return [];
			const step = run.steps[index];
			return addPlace(this.phaseError(phase, stepName(step), failure.error), run.placeOf(step));
		});
	}

	private noteTold(entries: readonly UnhandledError[]): void {
		for (const component of this.components.values()) component.noteTold?.(entries.map(({ error }) => error));
	}

	private hookError(phase: "init" | "stop", run: StepRun, { error, step }: UnhandledError): TesturioError {
		const failure = this.phaseError(phase, step ? stepName(step) : "a handler", error);
		return step ? addPlace(failure, run.placeOf(step)) : failure;
	}

	private phaseError(phase: "init" | "stop", step: string, cause: unknown): TesturioError {
		const reason = plainMessage(toError(cause));
		const details = { scenario: this.parts.config.name, step, reason };
		return createError(phase === "init" ? "ERR_INIT_FAILED" : "ERR_CLEANUP_FAILED", details, { cause });
	}

	// ─── Test cases ───

	private async runGroup(group: readonly TestCase[]): Promise<TestCaseResult[]> {
		const results: TestCaseResult[] = [];
		for (const testCase of group) results.push(await this.runTestCase(testCase));
		return results;
	}

	private async runTestCase(testCase: TestCase, options: SessionRunOptions = {}): Promise<TestCaseResult> {
		const { timeout, failOnWarnings } = this.parts.config;
		// use() adds to this copy only: names of further components are local to the test case
		const builder = new TestCaseBuilder(new Map(this.components));
		const lease = this.pool.lease();
		const ref = (): TestCaseEventRef => ({ ...this.ref, testCase: { id: run.id, name: testCase.name } });
		const common: HandlerWatch | undefined = this.initRun?.watch;
		const run = new TestCaseRun(testCase, builder, {
			timeout,
			failOnWarnings,
			stopTimeout: this.stopTimeout,
			abortSignal: options.signal ? AbortSignal.any([options.signal, this.cancelled.signal]) : this.cancelled.signal,
			scenario: this.parts.scenario,
			common,
			onBeforeExecute: async () => {
				checkRoutes(builder.getComponents());
				const pending = builder.getPendingComponents().map(({ component }) => component);
				builder.clearPendingComponents();
				await lease.start(pending);
				checkRoutes(builder.getComponents());
			},
			onAfterExecute: () => lease.end(),
			onStepStart: (step) => {
				this.reporters.send("onStepStart", { ...step, ...ref() });
				this.tell("onStepStart", options.onStepStart, step);
			},
			onStepComplete: (step) => {
				this.reporters.send("onStepComplete", { ...step, ...ref() });
				this.tell("onStepComplete", options.onStepComplete, step);
			},
		});
		this.reporters.send("onTestCaseStart", { name: testCase.name, ...ref() });
		const result = await run.run();
		for (const component of builder.getComponents()) this.used.add(component);
		this.reporters.send("onTestCaseComplete", { ...result, ...ref() });
		await this.reporters.settled();
		return result;
	}

	/** Like a reporter, the runner cannot harm the test case. The first error of each callback is a warning. */
	private tell<S>(method: string, callback: ((step: S) => unknown) | undefined, step: S): void {
		const warn = (cause: unknown) => {
			if (this.failedCallbacks.has(method)) return;
			this.failedCallbacks.add(method);
			const reason = errorText(toError(cause)).replace(/\.$/, "");
			this.warnings.push(createWarning("WARN_REPORTER_FAILED", { reporter: "runner", method, reason, cause }));
		};
		try {
			const answer = callback?.(step);
			if (isThenable(answer)) answer.then(undefined, warn);
		} catch (error) {
			warn(error);
		}
	}

	/** Result of a test case that cannot run */
	private reportBroken(testCase: TestCase, error: DescribedError): TestCaseResult {
		const { name } = testCase;
		const id = testCase.renewId();
		const ref: TestCaseEventRef = { ...this.ref, testCase: { id, name } };
		const files = this.initFiles.map(({ file }) => file);
		const result = brokenResult(testCase, id, Date.now(), error, files);
		this.areInitFilesShown = true;
		this.reporters.send("onTestCaseStart", { name, ...ref });
		this.reporters.send("onTestCaseComplete", { ...result, ...ref });
		return result;
	}

	private compose(testCases: TestCaseResult[]): TestResult {
		const { warnings, startTime } = this;
		const { config } = this.parts;
		const failing = config.failOnWarnings ? warnings.filter(({ code }) => !HARMLESS.has(code)) : [];
		const texts = [...this.errors.map(({ text }) => text), ...failing.map(({ message }) => message)];
		return composeResult({
			name: config.name,
			startTime,
			endTime: Date.now(),
			testCases,
			warnings,
			error: joinTexts(texts) || undefined,
			stackTrace: this.errors[0]?.error.stack,
		});
	}
}
