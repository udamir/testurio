/**
 * DataSource Step Builder
 *
 * Builder for DataSource operations in testCase.
 * Provides declarative API for direct SDK callback operations.
 *
 * Per design:
 * - Contains NO logic, only step registration
 * - All execution logic is in the Component
 */

import { withDesc } from "../base/base.utils";
import type { DescribedArguments } from "../base/hook-builder";
import { BaseStepBuilder } from "../base/step-builder";
import { DataSourceHookBuilder } from "./datasource.hook-builder";
import type { ExecContext } from "./datasource.types";

/**
 * DataSource Step Builder
 *
 * Provides declarative API for DataSource exec operations.
 * All methods register steps - no execution logic here.
 *
 * @template TClient - Native SDK client type
 */
export class DataSourceStepBuilder<TClient = unknown> extends BaseStepBuilder {
	/**
	 * Execute an operation using the native client
	 *
	 * Overloads:
	 * - exec(callback) - Execute with callback only
	 * - exec(description, callback) - Execute with description for reports
	 *
	 * The callback also gets a signal that is aborted when the step or the test case ends.
	 *
	 * @returns DataSourceHookBuilder for chaining assert() and timeout()
	 *
	 * @example
	 * // Without description
	 * redis.exec(async (client) => client.get("key"))
	 *
	 * @example
	 * // With description (for better reports)
	 * redis.exec("fetch user from cache", async (client) => client.get("user:123"))
	 *
	 * @example
	 * // With timeout via chain
	 * redis.exec(async (client) => client.get("key")).timeout(5000)
	 *
	 * @example
	 * // Stop the query with the step
	 * db.exec("slow query", async (client, { signal }) => client.query({ query, abort_signal: signal })).timeout(500)
	 *
	 * @example
	 * // With assertion
	 * redis.exec("get user", async (client) => client.get("user:123"))
	 *   .assert("user should exist", (val) => val !== null)
	 */
	exec<T>(callback: (client: TClient, context: ExecContext) => Promise<T>): DataSourceHookBuilder<T>;
	exec<T>(
		description: string,
		callback: (client: TClient, context: ExecContext) => Promise<T>
	): DataSourceHookBuilder<T>;
	exec<T>(
		...args: DescribedArguments<(client: TClient, context: ExecContext) => Promise<T>>
	): DataSourceHookBuilder<T> {
		const [description, callback] = this.argumentsOf("exec").described(
			"callback",
			...withDesc<[(client: TClient, context: ExecContext) => Promise<T>]>(args)
		);

		return this.registerStep(
			{
				type: "exec",
				description: description ?? "exec",
				params: {
					callback,
					description,
				},
				handlers: [],
				mode: "action",
			},
			DataSourceHookBuilder<T>
		);
	}
}
