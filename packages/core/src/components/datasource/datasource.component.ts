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

import { BaseComponent } from "../base/base.component";
import type { ITestCaseContext } from "../base/base.types";
import { stampMetadata, TimeoutError } from "../base/base.utils";
import { checkComponentOptions, checkDataSourceAdapter } from "../base/component-options";
import type { StepContext } from "../base/dispatch.types";
import { runWithRetry } from "../base/retry";
import type { RetryPolicy } from "../base/retry.types";
import type { Handler, Step } from "../base/step.types";
import { DataSourceStepBuilder } from "./datasource.step-builder";
import type { ClientOf, DataSourceAdapter, DataSourceOptions } from "./datasource.types";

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

	/**
	 * Create a new DataSource component
	 *
	 * @param name - Component name (must be unique within scenario)
	 * @param options - Component options including adapter
	 */
	constructor(name: string, options: DataSourceOptions<A>) {
		checkComponentOptions(new.target.name, name, options, { adapter: checkDataSourceAdapter });
		super(name);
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
	 * `.timeout(ms)` semantics: a step-level deadline. When it fires, the
	 * entire retry loop (or single attempt) is terminated with a `TimeoutError`.
	 * The in-flight SDK call is abandoned; cooperative cancellation requires
	 * `AbortSignal` plumbing (planned follow-up task).
	 */
	private async executeExec(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			callback: (client: ClientOf<A>) => Promise<unknown>;
			description?: string;
			timeout?: number;
			retry?: RetryPolicy<unknown>;
		};

		// Stamp the identifiable query BEFORE the loop is awaited, so that even
		// a thrown / timed-out call still captures what was attempted. Prefer
		// the user-supplied description; fall back to the callback source.
		stampMetadata(step, { request: params.description ?? params.callback.toString() });

		const client = this.getClient();
		const attempt = (): Promise<unknown> => this.callUser(step, "exec", () => params.callback(client));

		// The retry loop (if any) runs underneath the step-level timeout.
		const { retry } = params;
		const loop: Promise<unknown> = retry
			? runWithRetry(
					{ ...retry, predicate: (result) => this.callUser(step, "retry", () => retry.predicate(result)) },
					attempt,
					`DataSource.exec(${params.description ?? "exec"})`,
					context
				)
			: attempt();

		const result: unknown = params.timeout
			? await this.withTimeout(loop, params.timeout, params.description)
			: await loop;

		// Stamp response before handlers run so a failed assertion still leaves
		// the response visible to the reporter.
		stampMetadata(step, { response: result });

		await this.executeHandlers(step, result);
	}

	/**
	 * Race a promise against a wall-clock deadline. Rejects with `TimeoutError`
	 * if the deadline fires before `promise` settles.
	 */
	private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, description?: string): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				const desc = description ? `"${description}"` : "exec";
				reject(new TimeoutError(`Step ${desc} timeout after ${timeoutMs}ms`));
			}, timeoutMs);
		});
		try {
			return await Promise.race([promise, timeout]);
		} finally {
			if (timer) clearTimeout(timer);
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
	 * @throws Error if component is not started
	 */
	getClient(): ClientOf<A> {
		if (!this.isStarted()) {
			throw new Error(`DataSource "${this.name}" is not started. Call start() first.`);
		}
		return this.adapter.getClient() as ClientOf<A>;
	}

	/**
	 * Execute an operation using the native client.
	 *
	 * This is the direct exec method for programmatic use outside of testCase.
	 * Inside testCase, use the step builder: test.use(dataSource).exec(...)
	 *
	 * @param callback - Function receiving the native client
	 * @returns Result of the callback
	 */
	async exec<T>(callback: (client: ClientOf<A>) => Promise<T>): Promise<T> {
		const client = this.getClient();
		return callback(client);
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	/**
	 * Start the component (connects adapter).
	 */
	protected async doStart(): Promise<void> {
		await this.adapter.init();
	}

	/**
	 * Stop the component (disconnects adapter).
	 */
	protected async doStop(): Promise<void> {
		await this.adapter.dispose();
	}
}
