/**
 * DataSource Component
 *
 * Provides direct SDK access to data stores (Redis, PostgreSQL, MongoDB, etc.)
 * via pluggable adapters. Unlike network components, DataSource does not use
 * protocols or hooks - it provides direct exec() access to native clients.
 *
 * Extends BaseComponent for consistent lifecycle and error handling.
 *
 * Key differences from network components:
 * - No hooks (registerHook/clearHooks are no-ops effectively)
 * - All steps are mode: "action" (direct execution)
 * - No protocol layer (adapter provides direct client access)
 */

import { createError } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import { TesturioError, type TimeoutError } from "../../errors/testurio-error";
import { Deadline, patience } from "../../execution/time-limit";
import { toError } from "../../utils";
import { BaseComponent } from "../base/base.component";
import type { ITestCaseContext, Lifetime } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import { checkComponentOptions, checkDataSourceAdapter, checkLifetime } from "../base/component-options";
import type { StepContext } from "../base/dispatch.types";
import { runWithRetry } from "../base/retry";
import type { RetryPolicy } from "../base/retry.types";
import type { Handler, Step } from "../base/step.types";
import { callUser } from "../base/user-function";
import { DataSourceStepBuilder } from "./datasource.step-builder";
import type { ClientOf, DataSourceAdapter, DataSourceOptions, ExecContext } from "./datasource.types";
import { hideSecrets, secretsOf } from "./driver-error";
import { closeAdapter, openAdapter } from "./shared-adapter";

/** What the attempts of one step have given until now */
interface Attempts {
	count: number;
	last?: { result: unknown } | { error: unknown };
}

/**
 * DataSource Component
 *
 * @typeParam A - Adapter type extending DataSourceAdapter
 *
 * The client type is automatically inferred from the adapter using `ClientOf<A>`.
 *
 * @example
 * ```typescript
 * const cache = new DataSource("cache", {
 *   adapter: new RedisAdapter({ host: "localhost", port: 6379 }),
 * });
 *
 * const tc = testCase("test", (test) => {
 *   const redis = test.use(cache);
 *   // client is automatically typed as Redis (from ioredis)
 *   redis.exec("get user", async (client) => client.get("user:123"))
 *     .assert("user should exist", (val) => val !== null);
 * });
 * ```
 */
export class DataSource<A extends DataSourceAdapter<unknown, unknown>> extends BaseComponent<
	DataSourceStepBuilder<ClientOf<A>>
> {
	/** Adapter instance */
	readonly adapter: A;

	readonly role = "resource";
	readonly lifetime: Lifetime;

	/** Passwords of the adapter, read when the first error comes */
	private secrets?: string[];
	/** Aborted when the component stops */
	private life = new AbortController();

	/**
	 * Create a new DataSource component
	 *
	 * @param name - Component name (must be unique within scenario)
	 * @param options - Component options including adapter
	 */
	constructor(name: string, options: DataSourceOptions<A>) {
		checkComponentOptions(new.target.name, name, options, {
			adapter: checkDataSourceAdapter,
			lifetime: checkLifetime,
		});
		super(name);
		this.lifetime = options.lifetime ?? "scenario";
		this.adapter = options.adapter;
	}

	getResources(): readonly object[] {
		return [this.adapter];
	}

	// =========================================================================
	// Step Builder Creation
	// =========================================================================

	/**
	 * Create a step builder for use in testCase
	 *
	 * Called by TestCaseBuilder.use()
	 */
	createStepBuilder(context: ITestCaseContext): DataSourceStepBuilder<ClientOf<A>> {
		return new DataSourceStepBuilder<ClientOf<A>>(context, this);
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	/**
	 * Execute a step based on its type.
	 *
	 * DataSource only supports "exec" step type with mode: "action".
	 */
	async executeStep(step: Step, context?: StepContext): Promise<void> {
		switch (step.type) {
			case "exec":
				await this.executeExec(step, context);
				break;
			default:
				throw this.unknownStep(step);
		}
	}

	/**
	 * Execute an exec step.
	 *
	 * 1. Get native client from adapter
	 * 2. Run the attempt (or retry loop, if `.retry(...)` is set) under the
	 *    optional step-level wall-clock deadline (`.timeout(ms)`)
	 * 3. Run handlers on the terminal result (e.g., assert)
	 *
	 * The callback gets a signal that is aborted when the step or the test case ends. At the
	 * deadline the step fails at once, also when the callback does not listen to it.
	 */
	private async executeExec(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			callback: (client: ClientOf<A>, context: ExecContext) => Promise<unknown>;
			description?: string;
			timeout?: number;
			retry?: RetryPolicy<unknown>;
		};
		const { callback, description, timeout, retry } = params;

		// Stamp the identifiable query BEFORE the loop is awaited, so that even
		// a thrown / timed-out call still captures what was attempted. Prefer
		// the user-supplied description; fall back to the callback source.
		stampMetadata(step, { request: description ?? callback.toString() });

		const client = this.clientFor("exec");
		const attempts: Attempts = { count: 0 };
		const execName = `exec(${description === undefined ? "" : `"${description}"`})`;
		const place = { component: this.name, componentType: this.kind, function: execName };
		const attempt = async (signal: AbortSignal): Promise<unknown> => {
			attempts.count++;
			try {
				const result = await callUser(() => this.hidden(async () => callback(client, { signal })), place);
				attempts.last = { result };
				return result;
			} catch (error) {
				attempts.last = { error };
				throw error;
			}
		};

		const deadline = new Deadline(
			patience(timeout),
			() => this.timeoutError(timeout, description, retry && attempts),
			context?.signal
		);
		try {
			const { signal } = deadline;
			// The retry loop (if any) runs underneath the step-level timeout.
			const result = await deadline.race(() =>
				retry
					? runWithRetry(
							{
								...retry,
								predicate: (result) =>
									callUser(() => retry.predicate(result), { ...place, function: `retry of ${execName}` }),
							},
							attempt,
							`DataSource.exec(${description ?? "exec"})`,
							{ signal }
						)
					: attempt(signal)
			);
			deadline.release();

			// Stamp response before handlers run so a failed assertion still leaves
			// the response visible to the reporter.
			stampMetadata(step, { response: result });

			await this.executeHandlers(step, result);
		} finally {
			deadline.end();
		}
	}

	private timeoutError(timeout: number | undefined, description = "exec", polled?: Attempts): TimeoutError {
		return createError("ERR_STEP_TIMEOUT", {
			component: this.name,
			componentType: "DataSource",
			method: "exec",
			description,
			timeout,
			attempts: polled && ` (${describeAttempts(polled)})`,
		});
	}

	/** Errors of a driver may repeat the password that it was given */
	private async hidden<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			this.secrets ??= secretsOf(this.adapter.config);
			throw hideSecrets(error, this.secrets);
		}
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	/**
	 * Execute a single handler.
	 *
	 * DataSource supports:
	 * - assert: Validate result with predicate
	 */
	protected async executeHandler(handler: Handler, step: Step, payload: unknown): Promise<unknown> {
		return this.executeCommonHandler(handler, step, payload);
	}

	// =========================================================================
	// Hook Matching (No-op for DataSource)
	// =========================================================================

	/**
	 * Create hook matcher.
	 *
	 * DataSource doesn't use hooks - all steps are action mode.
	 * This is required by abstract base class but never called.
	 */
	protected createHookMatcher(_step: Step): (message: unknown) => boolean {
		// DataSource doesn't use hooks - return always-false matcher
		return () => false;
	}

	// =========================================================================
	// Client Access
	// =========================================================================

	/**
	 * Get the native SDK client.
	 *
	 * @throws UsageError if component is not started
	 */
	getClient(): ClientOf<A> {
		return this.clientFor("getClient");
	}

	private clientFor(method: string): ClientOf<A> {
		if (!this.isStarted()) throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method });
		return this.adapter.getClient() as ClientOf<A>;
	}

	/**
	 * Execute an operation using the native client.
	 *
	 * This is the direct exec method for programmatic use outside of testCase.
	 * Inside testCase, use the step builder: test.use(dataSource).exec(...)
	 *
	 * @param callback - Function receiving the native client and a signal that is aborted when the component stops
	 * @returns Result of the callback
	 */
	async exec<T>(callback: (client: ClientOf<A>, context: ExecContext) => Promise<T>): Promise<T> {
		const client = this.clientFor("exec");
		return this.hidden(async () => callback(client, { signal: this.life.signal }));
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	/**
	 * Start the component (connects adapter).
	 */
	protected async doStart(): Promise<void> {
		this.life = new AbortController();
		try {
			await this.hidden(() => openAdapter(this.adapter, this));
		} catch (error) {
			throw error instanceof TesturioError ? error.withPlace(this.place()) : error;
		}
	}

	/**
	 * Stop the component (disconnects adapter).
	 */
	protected async doStop(): Promise<void> {
		this.life.abort();
		await this.hidden(() => closeAdapter(this.adapter, this));
	}
}

function describeAttempts({ count, last }: Attempts): string {
	const number = `${count} attempt${count === 1 ? "" : "s"}`;
	if (!last) return number;
	const [title] = "error" in last ? toError(last.error).message.split("\n") : [];
	return "error" in last
		? `${number}, last error: ${title}`
		: `${number}, last result: ${describeValue(last.result).replace(/\s*\n\s*/g, " ")}`;
}
