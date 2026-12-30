/**
 * Client Component - Sync client for request/response protocols (HTTP, gRPC unary).
 *
 * Response handling modes:
 * - onResponse / waitResponse: The response may arrive before or after the step starts
 */

import { isDeepStrictEqual } from "node:util";
import { checkTls, isObject, required } from "../../errors/checks";
import { createError } from "../../errors/create-error";
import { TesturioError } from "../../errors/testurio-error";
import type {
	Address,
	ISyncClientAdapter,
	ISyncProtocol,
	RequestResult,
	SyncValidationOptions,
	TargetAddress,
	TlsConfig,
} from "../../protocols/base";
import { toRequestResult } from "../../protocols/base";
import { fieldsOfSchema } from "../../protocols/http/routes";
import { toError } from "../../utils";
import type { SchemaLike, SyncSchemaInput } from "../../validation";
import { describeComponent } from "../base/arguments";
import type { ComponentAddresses, ITestCaseContext, Lifetime } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import {
	addressOrFunctionCheck,
	checkComponentOptions,
	checkedLater,
	checkLifetime,
	protocolCheck,
	switchesCheck,
} from "../base/component-options";
import { formatAddress } from "../base/component-roles";
import type { StepContext } from "../base/dispatch.types";
import type { Hook } from "../base/hook.types";
import { validatePayload } from "../base/payload-validation";
import { runWithRetry } from "../base/retry";
import type { RetryPolicy } from "../base/retry.types";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import { resolveTarget } from "../base/target-address";
import { SyncClientStepBuilder } from "./sync-client.step-builder";

interface RequestParams<P extends ISyncProtocol> {
	messageType: string;
	data?: ValueOrFactory<P["$request"]>;
	retry?: RetryPolicy<P["$response"]>;
}

export interface ClientOptions<P extends ISyncProtocol = ISyncProtocol> {
	protocol: P;
	/** A function is asked at the start, for example for the port that a server got: `() => server.address` */
	targetAddress: TargetAddress;
	tls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: SyncValidationOptions;
	/** How long it runs: `"scenario"` (default), `"file"` or `"run"`. See the guide "Keep Components Running" */
	lifetime?: Lifetime;
}

export class Client<P extends ISyncProtocol = ISyncProtocol> extends ServiceComponent<P, SyncClientStepBuilder<P>> {
	private readonly _target: TargetAddress;
	/** The target after the start, when a function chooses it */
	private _address?: Address;
	private readonly _tls?: TlsConfig;
	private readonly _schema?: SyncSchemaInput;
	private readonly _validation?: SyncValidationOptions;
	private _clientAdapter?: ISyncClientAdapter;
	/** The hooks that wait for the response of a request, by its step */
	private readonly responseHooks = new WeakMap<Step, Hook[]>();

	readonly role = "client";
	readonly lifetime: Lifetime;

	constructor(name: string, options: ClientOptions<P>) {
		checkComponentOptions(new.target.name, name, options, {
			protocol: protocolCheck("sync", "createClient"),
			targetAddress: required(addressOrFunctionCheck(options?.protocol)),
			tls: checkedLater,
			validation: switchesCheck("validateRequests", "validateResponses"),
			lifetime: checkLifetime,
		});
		super(name, options.protocol);
		this.lifetime = options.lifetime ?? "scenario";
		this._target = options.targetAddress;
		this._address = typeof options.targetAddress === "function" ? undefined : options.targetAddress;
		this._tls = checkTls(options.tls, this.place());
		this._schema = options.protocol.schema as SyncSchemaInput | undefined;
		this._validation = options.validation;
	}

	static create<P extends ISyncProtocol>(name: string, options: ClientOptions<P>): Client<P> {
		return new Client<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): SyncClientStepBuilder<P> {
		return new SyncClientStepBuilder<P>(context, this);
	}

	/** The address of the other side. One that a function chooses is known after the start. */
	get targetAddress(): Address {
		if (this._address) return this._address;
		throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method: "targetAddress" });
	}

	getAddresses(): ComponentAddresses {
		return { target: this._address };
	}

	get validationOptions(): SyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const hook = await super.registerHook(step, true);
		const { request } = step.params as { request?: Step };
		if (request) this.responseHooks.set(request, [...(this.responseHooks.get(request) ?? []), hook]);
		return hook;
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		switch (step.type) {
			case "request":
				await this.executeRequest(step, context);
				break;
			case "onResponse":
			case "waitResponse":
				await this.executeResponseStep(step, context);
				break;
			default:
				throw this.unknownStep(step);
		}
	}

	private async executeRequest(step: Step, context: StepContext = {}): Promise<void> {
		const { messageType, data, retry } = step.params as RequestParams<P>;
		const hooks = this.responseHooks.get(step) ?? [];
		const prepare = async (): Promise<P["$request"]> => {
			const request = await this.resolve(step, data);
			this.checkRequest(request);
			this.checkOutgoing(step.testCaseId, { operation: messageType, direction: "request", message: request });
			// Of a retry only the last attempt is of interest
			stampMetadata(step, { request });
			if (this._validation?.validateRequests !== false) this.autoValidate(messageType, "request", request);
			return request;
		};

		if (retry) {
			const policy: RetryPolicy<P["$response"]> = {
				...retry,
				predicate: (response) => this.callUser(step, "retry", () => retry.predicate(response)),
			};
			const attempt = async (signal: AbortSignal) => this.request(messageType, await prepare(), { signal });
			try {
				const response = await runWithRetry(policy, attempt, `Client.request("${messageType}")`, context);
				for (const hook of hooks) this.resolveHook(hook, response);
			} catch (error) {
				for (const hook of hooks) this.rejectHook(hook, toError(error));
				throw error;
			}
			return;
		}

		// The step ends when the request is on its way, its response belongs to the hooks
		const work = this.send(messageType, await prepare(), context.signal).then(
			(result) => {
				for (const hook of hooks) this.deliver(hook, messageType, result);
				if (hooks.length === 0 && !result.ok) throw this.failedAnswer(messageType, result.reason, result.code);
			},
			(error) => {
				for (const hook of hooks) this.rejectHook(hook, toError(error));
				if (hooks.length === 0) throw error;
			}
		);
		const { era } = this;
		const observed = work.catch((error) => this.trackUnhandledError(toError(error), step.testCaseId, era));
		// Nothing else waits for a request without a hook
		if (hooks.length === 0) this.trackRunning(step.testCaseId, observed);
	}

	/** A failed answer goes to a hook that looks at it. A hook without handlers expects success. */
	private deliver(hook: Hook, operation: string, result: RequestResult): void {
		if (result.ok || hook.step.handlers.length > 0) this.resolveHook(hook, result.response);
		else this.rejectHook(hook, this.failedAnswer(operation, result.reason, result.code));
	}

	private failedAnswer(operation: string, reason: string, code: unknown, cause?: unknown): Error {
		const address = formatAddress(this._address);
		return createError("ERR_REQUEST_FAILED", { ...this.place(), operation, address, reason, code }, { cause });
	}

	private async executeResponseStep(step: Step, context?: StepContext): Promise<void> {
		const { messageType, timeout = 5000 } = step.params as { messageType: string; timeout?: number };
		const hook = this.hookOf(step);
		try {
			const response = await this.awaitHook(hook, timeout, context);
			stampMetadata(step, { response });
			const failure = this.protocol.describeFailure?.(response);
			if (failure === undefined && this._validation?.validateResponses !== false) {
				this.autoValidate(messageType, "response", response);
			}
			await this.executeHandlers(step, response).catch((error) => {
				// A handler that expects success often fails for a reason that says nothing
				const isUnclear = failure !== undefined && error instanceof TesturioError && error.code === "ERR_HANDLER_THREW";
				throw isUnclear ? error.withPlace({ answer: failure }) : error;
			});
		} finally {
			if (!hook.persistent) this.removeHook(hook.id);
		}
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	protected override strictOrderHint(step: Step): string {
		const { request } = step.params as { request?: Step };
		if (!request || (request.params as { retry?: unknown }).retry === undefined) return super.strictOrderHint(step);
		return "remove strictOrder to accept it. A request with retry() ends with its response, so no step can wait for it.";
	}

	/** A response goes to the hooks of its request, see `registerHook()`. Nothing else arrives at a client. */
	protected createHookMatcher(): (message: unknown) => boolean {
		return () => false;
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	protected async executeHandler(handler: Handler, step: Step, payload: unknown): Promise<unknown> {
		return this.executeCommonHandler(handler, step, payload);
	}

	// =========================================================================
	// Schema Lookup
	// =========================================================================

	/**
	 * Look up schema for an operation by key and direction.
	 * Used by validate handler and auto-validation.
	 */
	lookupSchema(key: string, direction: string): SchemaLike | undefined {
		if (!this._schema) return undefined;
		const opSchema = this._schema[key];
		if (!opSchema) return undefined;
		if (direction === "request") return opSchema.request;
		if (direction === "response") return opSchema.response;
		return undefined;
	}

	protected schemaNames(direction: string): string[] {
		return Object.keys(this._schema ?? {}).filter((name) => this.lookupSchema(name, direction));
	}

	/** Nothing happens without a schema for the operation */
	private autoValidate(operation: string, direction: "request" | "response", data: unknown): void {
		const schema = this.lookupSchema(operation, direction);
		if (!schema) return;
		const message = direction === "request" ? withoutOptions(schema, data) : data;
		const value = direction === "request" ? (this.protocol.requestForSchema?.(operation, message) ?? message) : message;
		const place = { ...this.place(), operation, direction, kind: "Auto-validation" };
		validatePayload(value, { place, schema, known: [] });
	}

	/** @internal */
	checkRequest(request: unknown): void {
		const invalid = this.protocol.checkRequest?.(request);
		if (!invalid) return;
		const { part, expected, received, cause } = invalid;
		const argument = part ? `data.${part}` : "data";
		const details = { owner: describeComponent(this), method: "request", argument, expected, received };
		throw createError("ERR_INVALID_ARGUMENT", details, { cause });
	}

	// =========================================================================
	// Protocol Operations
	// =========================================================================

	/** Send a request outside of the steps. An answer that the protocol regards as a failure is an error. */
	async request(
		messageType: string,
		data?: P["$request"],
		{ signal }: { signal?: AbortSignal } = {}
	): Promise<P["$response"]> {
		const result = await this.send(messageType, data, signal);
		if (!result.ok) throw this.failedAnswer(messageType, result.reason, result.code);
		return result.response;
	}

	private async send(operation: string, data: P["$request"], signal?: AbortSignal): Promise<RequestResult> {
		const adapter = this._clientAdapter;
		if (!this.isStarted() || !adapter) {
			throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method: "request" });
		}
		try {
			return toRequestResult(await adapter.request<P["$request"], unknown>(operation, data, { signal }));
		} catch (error) {
			if (error instanceof TesturioError) throw error.withPlace({ ...this.place(), operation });
			const code = isObject(error) ? error.code : undefined;
			throw this.failedAnswer(operation, toError(error).message, code, error);
		}
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		await this.open(await resolveTarget(this, this._target));
	}

	async resume(): Promise<void> {
		const address = await resolveTarget(this, this._target);
		if (isDeepStrictEqual(address, this._address)) return;
		const old = this._clientAdapter;
		await this.open(address);
		await old?.close();
	}

	private async open(address: Address): Promise<void> {
		this._clientAdapter = await this.protocol.createClient({ targetAddress: address, tls: this._tls });
		this._address = address;
	}

	protected async doStop(): Promise<void> {
		if (this._clientAdapter) {
			await this._clientAdapter.close();
			this._clientAdapter = undefined;
		}
		this.clearHooks();
	}
}

/** `timeout` of request() is not sent, so the schema does not see it, unless it names a field `timeout` */
function withoutOptions(schema: SchemaLike, request: unknown): unknown {
	// What an own object checks is not known
	if (!("~standard" in schema) || !isObject(request) || !("timeout" in request)) return request;
	if (fieldsOfSchema(schema)?.timeout !== undefined) return request;
	const { timeout: _, ...message } = request;
	return message;
}
