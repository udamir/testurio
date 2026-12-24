/**
 * Server Component - Sync server for mock/proxy modes (HTTP, gRPC unary).
 *
 * Modes:
 * - Mock: No targetAddress - generates responses via handlers
 * - Proxy: With targetAddress - forwards to target, can intercept/transform
 *
 * Request handling modes:
 * - onRequest (non-strict): Works regardless of timing
 * - waitRequest (strict): Error if request arrives before step starts
 */

import { TesturioError } from "../../errors/testurio-error";
import type {
	Address,
	ISyncClientAdapter,
	ISyncProtocol,
	ISyncServerAdapter,
	MessageMatcher,
	SyncValidationOptions,
	TlsConfig,
} from "../../protocols/base";
import type { SchemaLike, SyncSchemaInput } from "../../validation";
import { ValidationError } from "../../validation";
import { recordAssertion } from "../base/assertion-recording";
import type { ITestCaseContext } from "../base/base.types";
import { DropMessageError, sleep, stampMetadata } from "../base/base.utils";
import type { Hook } from "../base/hook.types";
import { ServiceComponent } from "../base/service.component";
import type { Handler, Step } from "../base/step.types";
import { SyncServerStepBuilder } from "./sync-server.step-builder";

export interface ServerOptions<P extends ISyncProtocol = ISyncProtocol> {
	protocol: P;
	listenAddress: Address;
	targetAddress?: Address;
	tls?: TlsConfig;
	/** Control auto-validation behavior */
	validation?: SyncValidationOptions;
}

export class Server<P extends ISyncProtocol = ISyncProtocol> extends ServiceComponent<P, SyncServerStepBuilder<P>> {
	private readonly _listenAddress: Address;
	private readonly _targetAddress?: Address;
	private readonly _tls?: TlsConfig;
	private readonly _schema?: SyncSchemaInput;
	private readonly _validation?: SyncValidationOptions;
	private _serverAdapter?: ISyncServerAdapter;
	private _clientAdapter?: ISyncClientAdapter;

	constructor(name: string, options: ServerOptions<P>) {
		super(name, options.protocol);
		this._listenAddress = options.listenAddress;
		this._targetAddress = options.targetAddress;
		this._tls = options.tls;
		this._schema = options.protocol.schema as SyncSchemaInput | undefined;
		this._validation = options.validation;
	}

	static create<P extends ISyncProtocol>(name: string, options: ServerOptions<P>): Server<P> {
		return new Server<P>(name, options);
	}

	createStepBuilder(context: ITestCaseContext): SyncServerStepBuilder<P> {
		return new SyncServerStepBuilder<P>(context, this);
	}

	get isProxy(): boolean {
		return this._targetAddress !== undefined;
	}

	get validationOptions(): SyncValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Hook Registration
	// =========================================================================

	async registerHook(step: Step): Promise<Hook> {
		const withPending = step.type === "waitRequest";
		return super.registerHook(step, withPending);
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step): Promise<void> {
		switch (step.type) {
			case "onRequest":
			case "onResponse":
				// Hook steps are no-op - triggered by incoming requests
				break;
			case "waitRequest":
				await this.executeWaitRequest(step);
				break;
			default:
				throw new Error(`Unknown step type: ${step.type} for Server ${this.name}`);
		}
	}

	private async executeWaitRequest(step: Step): Promise<void> {
		const params = step.params as {
			messageType: string;
			timeout?: number;
		};
		const timeout = params.timeout ?? 5000;

		const hook = this.findHookByStepId(step.id);
		if (!hook) {
			throw new Error(`No hook found for waitRequest: ${params.messageType}`);
		}

		// Strict ordering check for waitRequest
		if (hook.resolved) {
			throw new Error(
				`Strict ordering violation: Request arrived before waitRequest started. ` +
					`Step: ${step.id}, messageType: ${params.messageType}. ` +
					`Use onRequest() if ordering doesn't matter.`
			);
		}

		try {
			// Wait for handleIncomingRequest to resolve (after executing handlers)
			await this.awaitHook(hook, timeout);
		} finally {
			if (!hook.persistent) {
				this.removeHook(hook.id);
			}
		}
	}

	// =========================================================================
	// Request Handling
	// =========================================================================

	async handleIncomingRequest(messageType: string, request: P["$request"]): Promise<P["$response"] | null> {
		// Auto-validate incoming request
		if (this._validation?.validateRequests !== false) {
			this.autoValidate(messageType, "request", request);
		}

		const message = { type: messageType, payload: request };

		const hook = this.findMatchingHook(message);
		if (!hook) {
			if (this.isProxy) {
				return this.forwardUnmatched(messageType, request);
			}
			return null; // No handler - protocol sends default 404
		}

		const step = hook.step;
		const isWaitStep = step.type === "waitRequest";

		// Stamp incoming request payload before handlers run so it's visible
		// even if a handler throws.
		stampMetadata(step, { request });

		try {
			const result = await this.executeServerHandlers(step, message);

			// Notify wait step that handling is complete
			if (isWaitStep) {
				this.resolveHook(hook, undefined);
			}

			if (!result) {
				return null;
			}

			if (result.type === "response") {
				stampMetadata(step, { response: result.payload });
				return result.payload as P["$response"];
			}

			if (this.isProxy) {
				const forwarded = await this.forwardRequest(result.type, result.payload, request);
				stampMetadata(step, { response: forwarded });
				return forwarded;
			}

			return null;
		} catch (error) {
			// Notify wait step of error
			if (isWaitStep) {
				this.rejectHook(hook, error instanceof Error ? error : new Error(String(error)));
			}

			if (error instanceof DropMessageError) {
				return null;
			}
			if (error instanceof Error) {
				this.trackUnhandledError(error);
			}
			throw error;
		}
	}

	/**
	 * Execute handlers for server step.
	 * Extracts payload from message and handles response type specially.
	 */
	private async executeServerHandlers<TMessage extends { type: string; payload: unknown }>(
		step: Step,
		message: TMessage
	): Promise<TMessage | null> {
		let payload = message.payload;
		let resultType = message.type;

		for (const handler of step.handlers) {
			const result = await this.executeHandler(handler, step, payload, message);

			if (result === null) {
				return null;
			}

			if (result !== undefined) {
				if (typeof result === "object" && result !== null && "type" in result && "payload" in result) {
					const typed = result as { type: string; payload: unknown };
					if (typed.type === "response") {
						return typed as unknown as TMessage;
					}
					payload = typed.payload;
					resultType = typed.type;
				} else {
					payload = result;
				}
			}
		}

		return { ...message, type: resultType, payload } as TMessage;
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	protected async executeHandler<TContext = unknown>(
		handler: Handler,
		step: Step,
		payload: unknown,
		_context?: TContext
	): Promise<unknown> {
		const params = handler.params as Record<string, unknown>;

		switch (handler.type) {
			case "assert": {
				const predicate = params.predicate as (p: unknown) => boolean | undefined | Promise<boolean | undefined>;
				const description = handler.description;
				try {
					const result = await predicate(payload);
					if (result === false) {
						const errorMsg = description ? `Assertion failed: ${description}` : "Assertion failed";
						recordAssertion(step, { passed: false, description, error: errorMsg });
						throw new Error(errorMsg);
					}
					recordAssertion(step, { passed: true, description });
					return undefined;
				} catch (err) {
					if (err instanceof Error && !err.message.startsWith("Assertion failed")) {
						recordAssertion(step, { passed: false, description, error: err.message });
					}
					throw err;
				}
			}

			case "transform": {
				const transformFn = params.handler as (p: unknown) => unknown | Promise<unknown>;
				return await transformFn(payload);
			}

			case "delay": {
				const ms = params.ms as number | (() => number);
				const delayMs = typeof ms === "function" ? ms() : ms;
				await sleep(delayMs);
				return undefined;
			}

			case "drop":
				throw new DropMessageError();

			case "proxy": {
				const transformFn = params.handler as ((p: unknown) => unknown | Promise<unknown>) | undefined;
				if (transformFn) {
					return await transformFn(payload);
				}
				return undefined;
			}

			case "mockResponse": {
				const responseHandler = params.handler as (p: unknown) => unknown | Promise<unknown>;
				const response = await responseHandler(payload);

				// Auto-validate outgoing mock response
				if (this._validation?.validateResponses !== false) {
					const ctx = _context as { type: string } | undefined;
					if (ctx?.type) {
						this.autoValidate(ctx.type, "response", response);
					}
				}

				return { type: "response", payload: response };
			}

			case "validate": {
				const explicitSchema = params.schema as SchemaLike | undefined;
				const lookupKey = params.lookupKey as string;
				const lookupDirection = params.lookupDirection as string;

				const schema = explicitSchema ?? this.lookupSchema(lookupKey, lookupDirection);
				if (!schema) {
					throw new ValidationError(`No schema registered for '${lookupKey}' (${lookupDirection})`, {
						componentName: this.name,
						operationId: lookupKey,
						direction: lookupDirection,
					});
				}

				try {
					return schema.parse(payload);
				} catch (cause) {
					if (cause instanceof ValidationError) throw cause;
					throw new ValidationError(`Validation failed for ${this.name} '${lookupKey}' (${lookupDirection})`, {
						componentName: this.name,
						operationId: lookupKey,
						direction: lookupDirection,
						cause,
					});
				}
			}

			default:
				return undefined;
		}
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
	// Hook Matching
	// =========================================================================

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		if (step.type !== "onRequest" && step.type !== "waitRequest" && step.type !== "onResponse") {
			return () => false;
		}

		const params = step.params as {
			messageType?: string;
			options?: { method?: string; path?: string };
		};

		const messageType = params.messageType ?? "";

		// Use protocol-specific matcher if available (e.g., HTTP method+path matching)
		if ("createMessageTypeMatcher" in this.protocol && typeof this.protocol.createMessageTypeMatcher === "function") {
			const protocolMatcher = (
				this.protocol.createMessageTypeMatcher as (
					messageType: string,
					options: unknown
				) => MessageMatcher<unknown> | string
			).bind(this.protocol);

			const matcher = protocolMatcher(messageType, params.options);

			if (typeof matcher === "function") {
				return (message: unknown): boolean => {
					const msg = message as { type: string; payload: unknown };
					return matcher(msg.type, msg.payload);
				};
			}

			return (message: unknown): boolean => {
				const msg = message as { type: string };
				return msg.type === matcher;
			};
		}

		// Fallback: simple string matching
		return (message: unknown): boolean => {
			const msg = message as { type: string };
			return msg.type === messageType;
		};
	}

	// =========================================================================
	// Protocol Operations
	// =========================================================================

	/** No hook sees that the backend has failed, so it is recorded here. An answer with an error status is no failure. */
	private async forwardUnmatched(messageType: string, request: P["$request"]): Promise<P["$response"]> {
		try {
			return await this.forwardRequest(messageType, request, request);
		} catch (error) {
			if (error instanceof TesturioError && error.code === "ERR_UPSTREAM") this.trackUnhandledError(error);
			throw error;
		}
	}

	/** @param received - The request as it arrived, when a proxy sends it on */
	async forwardRequest(messageType: string, data?: P["$request"], received?: P["$request"]): Promise<P["$response"]> {
		if (!this.isProxy) {
			throw new Error(`Server ${this.name} is not in proxy mode`);
		}

		if (!this._clientAdapter) {
			throw new Error(`Server ${this.name} is not started or has no client adapter`);
		}

		return this._clientAdapter.request(messageType, data, { received });
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		this._serverAdapter = await this.protocol.createServer({
			listenAddress: this._listenAddress,
			tls: this._tls,
		});

		this._serverAdapter.onRequest((messageType, request) => this.handleIncomingRequest(messageType, request));

		if (this._targetAddress) {
			this._clientAdapter = await this.protocol.createClient({
				targetAddress: this._targetAddress,
				tls: this._tls,
			});
		}
	}

	protected async doStop(): Promise<void> {
		if (this._serverAdapter) {
			await this._serverAdapter.stop();
			this._serverAdapter = undefined;
		}

		if (this._clientAdapter) {
			await this._clientAdapter.close();
			this._clientAdapter = undefined;
		}

		this.clearHooks();
	}
}
