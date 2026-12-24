/**
 * Client Component - Sync client for request/response protocols (HTTP, gRPC unary).
 *
 * Response handling modes:
 * - onResponse (non-strict): Works regardless of timing
 * - waitResponse (strict): Error if response arrives before step starts
 */

import { checkAddress, checkTls, required } from "../../errors/checks";
import type {
	Address,
	ISyncClientAdapter,
	ISyncProtocol,
	SyncValidationOptions,
	TlsConfig,
} from "../../protocols/base";
import { toError } from "../../utils";
import type { SchemaLike, SyncSchemaInput } from "../../validation";
import { ValidationError } from "../../validation";
import type { ComponentAddresses, ITestCaseContext } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import { checkComponentOptions, checkedLater, protocolCheck, switchesCheck } from "../base/component-options";
import type { StepContext } from "../base/dispatch.types";
import type { Hook } from "../base/hook.types";
import { runWithRetry } from "../base/retry";
import type { RetryPolicy } from "../base/retry.types";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import { SyncClientStepBuilder } from "./sync-client.step-builder";

interface ResponseMessage {
	type: string;
	payload: unknown;
}

export interface ClientOptions<P extends ISyncProtocol = ISyncProtocol> {
	protocol: P;
	targetAddress: Address;
	tls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: SyncValidationOptions;
}

export class Client<P extends ISyncProtocol = ISyncProtocol> extends ServiceComponent<P, SyncClientStepBuilder<P>> {
	private readonly _targetAddress: Address;
	private readonly _tls?: TlsConfig;
	private readonly _schema?: SyncSchemaInput;
	private readonly _validation?: SyncValidationOptions;
	private _clientAdapter?: ISyncClientAdapter;

	readonly role = "client";

	constructor(name: string, options: ClientOptions<P>) {
		checkComponentOptions(new.target.name, name, options, {
			protocol: protocolCheck("sync", "createClient"),
			targetAddress: required(checkAddress),
			tls: checkedLater,
			validation: switchesCheck("validateRequests", "validateResponses"),
		});
		super(name, options.protocol);
		this._targetAddress = options.targetAddress;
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

	get targetAddress(): Address {
		return this._targetAddress;
	}

	getAddresses(): ComponentAddresses {
		return { target: this._targetAddress };
	}

	get validationOptions(): SyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const withPending = step.type === "onResponse" || step.type === "waitResponse";
		return super.registerHook(step, withPending);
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

	private async executeRequest(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			messageType: string;
			data?: ValueOrFactory<P["$request"]>;
			retry?: RetryPolicy<P["$response"]>;
		};

		// Find matching response hooks (already registered with pending in Phase 1).
		// Scope to the originating test case so parallel test cases sharing this
		// Client don't resolve each other's onResponse/waitResponse hooks.
		const preMatchMessage: ResponseMessage = { type: params.messageType, payload: undefined };
		const matchingHooks = this.findAllMatchingHooks(preMatchMessage, step.testCaseId);

		if (params.retry) {
			// Retry path: per-attempt re-resolution + re-validation (per design §2.2).
			// Owns the loop, delivers only the terminal response to hooks.
			const attempt = async (): Promise<P["$response"]> => {
				const data = await this.resolve(step, params.data);
				// Stamp the latest attempt's request for the reporter. Overwriting
				// is intentional — only the terminal attempt's input is interesting.
				stampMetadata(step, { request: data });
				if (this._validation?.validateRequests !== false) {
					this.autoValidate(params.messageType, "request", data);
				}
				return this.request(params.messageType, data);
			};
			try {
				const { predicate } = params.retry;
				const policy: RetryPolicy<P["$response"]> = {
					...params.retry,
					predicate: (response) => this.callUser(step, "retry", () => predicate(response)),
				};
				const finalResponse = await runWithRetry(policy, attempt, `Client.request("${params.messageType}")`, context);
				for (const hook of matchingHooks) this.resolveHook(hook, finalResponse);
			} catch (error) {
				const err = error instanceof Error ? error : new Error(String(error));
				for (const hook of matchingHooks) this.rejectHook(hook, err);
				throw err;
			}
			return;
		}

		// Non-retry path: synchronous data resolution + validation BEFORE firing
		// the request, so a validation throw bubbles out of executeRequest as a
		// step error (matches pre-task-024 contract that schema-validation tests
		// depend on). Then fire-and-forget the request promise with hook plumbing.
		const data = await this.resolve(step, params.data);
		stampMetadata(step, { request: data });
		if (this._validation?.validateRequests !== false) {
			this.autoValidate(params.messageType, "request", data);
		}
		const requestPromise = this.request(params.messageType, data);
		// Safety net: if no hook attaches its own .catch (empty matchingHooks, or
		// every hook skipped by the `!hook.step` guard below), the request promise
		// would be unobserved and a rejection (e.g. fetch failed during teardown)
		// would surface as a Node unhandledRejection. Route orphan rejections
		// through the scenario's unhandled-error machinery instead.
		requestPromise.catch((error) => {
			this.trackUnhandledError(toError(error), step.testCaseId);
		});
		for (const hook of matchingHooks) {
			if (!hook.step) continue;
			requestPromise
				.then((response) => {
					this.resolveHook(hook, response);
				})
				.catch((error) => {
					this.rejectHook(hook, error instanceof Error ? error : new Error(String(error)));
				});
		}
	}

	private async executeResponseStep(step: Step, context?: StepContext): Promise<void> {
		const params = step.params as {
			messageType: string;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.hookOf(step);

		// Strict ordering check for waitResponse
		if (step.type === "waitResponse" && hook.resolved) {
			throw new Error(
				`Strict ordering violation: Response arrived before waitResponse started. ` +
					`Step: ${step.id}, messageType: ${params.messageType}. ` +
					`Use onResponse() if ordering doesn't matter.`
			);
		}

		try {
			const response = await this.awaitHook(hook, timeout, context);
			stampMetadata(step, { response });

			// Auto-validate incoming response
			if (this._validation?.validateResponses !== false) {
				this.autoValidate(params.messageType, "response", response);
			}

			await this.executeHandlers(step, response);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		if (step.type !== "onResponse" && step.type !== "waitResponse") {
			return () => false;
		}

		const params = step.params as { messageType: string };

		return (message: unknown): boolean => {
			const msg = message as ResponseMessage;
			return msg.type === params.messageType;
		};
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

	/**
	 * Auto-validate data against registered schema.
	 * No-op if no schema is registered for the given key/direction.
	 */
	private autoValidate(key: string, direction: string, data: unknown): void {
		const schema = this.lookupSchema(key, direction);
		if (!schema) return;

		try {
			schema.parse(data);
		} catch (cause) {
			throw new ValidationError(`Auto-validation failed for ${this.name} '${key}' (${direction})`, {
				componentName: this.name,
				operationId: key,
				direction,
				cause,
			});
		}
	}

	// =========================================================================
	// Protocol Operations
	// =========================================================================

	async request(messageType: string, data?: P["$request"]): Promise<P["$response"]> {
		if (!this.isStarted()) {
			throw new Error(`Client ${this.name} is not started`);
		}

		if (!this._clientAdapter) {
			throw new Error(`Client ${this.name} has no client adapter`);
		}

		return this._clientAdapter.request(messageType, data);
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		this._clientAdapter = await this.protocol.createClient({
			targetAddress: this._targetAddress,
			tls: this._tls,
		});
	}

	protected async doStop(): Promise<void> {
		if (this._clientAdapter) {
			await this._clientAdapter.close();
			this._clientAdapter = undefined;
		}
		this.clearHooks();
	}
}
