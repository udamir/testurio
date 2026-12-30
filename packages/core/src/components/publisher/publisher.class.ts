/**
 * Publisher Component
 *
 * Fire-and-forget message publishing to message queues.
 * Extends BaseComponent directly (no protocol required).
 */

import type { Codec } from "../../codecs";
import { defaultJsonCodec } from "../../codecs";
import { checkCodec, checkTopicSchemas, isObject } from "../../errors/checks";
import { createError, createWarning, type TestWarning } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import type { MQValidationOptions } from "../../protocols/base";
import { toError } from "../../utils";
import type { SchemaLike } from "../../validation";
import { ArgumentCheck } from "../base/arguments";
import { BaseComponent } from "../base/base.component";
import type { ITestCaseContext } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import { checkComponentOptions, queueAdapterCheck, switchesCheck } from "../base/component-options";
import { validatePayload } from "../base/payload-validation";
import type { Handler, Step, ValueOrFactory } from "../base/step.types";
import type {
	DefaultTopics,
	IMQAdapter,
	IMQPublisherAdapter,
	PublishResult,
	TopicSchemas,
	Topics,
	UnknownPublisherAdapter,
} from "../mq.base";
import { queueError } from "../mq.base/queue-error";
import { PublisherStepBuilder } from "./publisher.step-builder";

/** The options of a Publisher but its schema */
interface CommonOptions<A> {
	/** Message queue adapter, for example `KafkaAdapter` */
	adapter: A;
	/**
	 * Codec for message serialization.
	 * Defaults to JSON codec.
	 */
	codec?: Codec;
	/** Control auto-validation behavior */
	validation?: MQValidationOptions;
}

export interface PublisherOptions<T = DefaultTopics, A = UnknownPublisherAdapter> extends CommonOptions<A> {
	/** Schemas of the payloads by topic. An invalid payload is not sent. */
	schema?: TopicSchemas<T>;
}

/** With schemas that give the topics their types */
export interface PublisherSchemaOptions<S, A> extends CommonOptions<A> {
	schema: S;
}

/**
 * Publisher Component
 *
 * Publishes messages to message queue topics.
 * No hooks - fire-and-forget only.
 *
 * Uses self-referential constraint `T extends Topics<T>` which:
 * - Does NOT require T to have an index signature
 * - Allows strict typing with specific topic keys
 * - Falls back to loose mode when T = DefaultTopics
 *
 * @template T - Topics type for topic/payload validation
 * @template A - The adapter
 */
export class Publisher<
	T extends Topics<T> = DefaultTopics,
	A extends IMQAdapter = UnknownPublisherAdapter,
> extends BaseComponent<PublisherStepBuilder<T, A>> {
	private readonly _adapter: A;
	private readonly _codec: Codec;
	private readonly _schemas: ReadonlyMap<string, SchemaLike>;
	private readonly _validation?: MQValidationOptions;
	private _publisherAdapter?: IMQPublisherAdapter;
	/** By test case */
	private readonly _warnings = new Map<string, TestWarning[]>();

	readonly role = "resource";

	constructor(name: string, options: PublisherOptions<T, A>) {
		checkComponentOptions(new.target.name, name, options, {
			adapter: queueAdapterCheck("createPublisher"),
			codec: checkCodec,
			schema: checkTopicSchemas,
			validation: switchesCheck("validateMessages"),
		});
		super(name);
		this._adapter = options.adapter;
		this._codec = options.codec ?? defaultJsonCodec;
		this._schemas = new Map(Object.entries(options.schema ?? {}));
		this._validation = options.validation;
	}

	createStepBuilder(context: ITestCaseContext): PublisherStepBuilder<T, A> {
		return new PublisherStepBuilder<T, A>(context, this);
	}

	getResources(): readonly object[] {
		return [this._adapter];
	}

	get validationOptions(): MQValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Step Execution
	// =========================================================================

	async executeStep(step: Step): Promise<void> {
		switch (step.type) {
			case "publish":
				return this.executePublish(step);
			case "publishBatch":
				return this.executePublishBatch(step);
			default:
				throw this.unknownStep(step);
		}
	}

	private async executePublish(step: Step): Promise<void> {
		const params = step.params as {
			topic: string;
			payload: ValueOrFactory<unknown>;
			options?: ValueOrFactory<unknown>;
		};

		const payload = await this.resolve(step, params.payload);
		if (payload === undefined) {
			const hint = "a function has to return the payload. For a message without data use null.";
			throw new ArgumentCheck(this, step.type).invalid(
				"payload",
				"a value or a function that returns one",
				payload,
				hint
			);
		}
		stampMetadata(step, { message: payload });
		this.autoValidate(params.topic, payload);

		const options = await this.resolve(step, params.options, "options");
		await this.send(step, params.topic, (adapter) => adapter.publish(params.topic, payload, options));
	}

	private async executePublishBatch(step: Step): Promise<void> {
		const params = step.params as {
			topic: string;
			messages: ValueOrFactory<unknown[]>;
		};

		const messages = await this.resolve(step, params.messages);
		stampMetadata(step, { message: messages });

		if (!Array.isArray(messages)) {
			throw new ArgumentCheck(this, step.type).invalid("messages", "a list of messages", messages);
		}
		for (const [entry, message] of messages.entries()) {
			const payload = isObject(message) ? message.payload : message;
			this.autoValidate(params.topic, payload, { kind: `Auto-validation of messages[${entry}]`, entry });
		}
		if (messages.length === 0) return;

		await this.send(step, params.topic, (adapter) => adapter.publishBatch(params.topic, messages));
	}

	private async send(
		{ type: method, testCaseId }: Step,
		topic: string,
		call: (adapter: IMQPublisherAdapter) => Promise<void> | Promise<PublishResult>
	): Promise<void> {
		const adapter = this._publisherAdapter;
		if (!adapter) throw createError("ERR_NOT_STARTED", { ...this.place(), state: this.state, method });

		let result: Awaited<ReturnType<typeof call>>;
		try {
			result = await call(adapter);
		} catch (cause) {
			throw queueError("ERR_PUBLISH", { ...this.place(), topic }, cause);
		}
		if (!result || result.receivers !== 0 || testCaseId === undefined) return;
		const warning = createWarning("WARN_NO_RECEIVER", { ...this.place(), method, operation: topic });
		this._warnings.set(testCaseId, [...this.getWarnings(testCaseId), warning]);
	}

	getWarnings(testCaseId: string): readonly TestWarning[] {
		return this._warnings.get(testCaseId) ?? [];
	}

	clearHooks(testCaseId?: string): void {
		super.clearHooks(testCaseId);
		if (testCaseId === undefined) this._warnings.clear();
		else this._warnings.delete(testCaseId);
	}

	// =========================================================================
	// Schemas
	// =========================================================================

	/** Schema of the payloads of a topic */
	lookupSchema(topic: string): SchemaLike | undefined {
		return this._schemas.get(topic);
	}

	private autoValidate(topic: string, payload: unknown, place: ErrorDetails = {}): void {
		const schema = this.lookupSchema(topic);
		if (!schema || this._validation?.validateMessages === false) return;
		validatePayload(payload, {
			place: { ...this.place(), operation: topic, direction: "publish", kind: "Auto-validation", ...place },
			schema,
			known: [],
		});
	}

	// =========================================================================
	// Hook Matching (Publisher has no hooks)
	// =========================================================================

	protected createHookMatcher(_step: Step): (message: unknown) => boolean {
		// Publisher has no hooks - always return false
		return () => false;
	}

	// =========================================================================
	// Handler Execution (Publisher has no handlers)
	// =========================================================================

	protected async executeHandler<TContext = unknown>(
		_handler: Handler,
		_payload: unknown,
		_context?: TContext
	): Promise<unknown> {
		// Publisher has no handlers
		return undefined;
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		this._publisherAdapter = await this._adapter.createPublisher(this._codec);
		this._publisherAdapter.onError?.((error) => this.trackUnhandledError(toError(error)));
	}

	protected async doStop(): Promise<void> {
		if (this._publisherAdapter) {
			await this._publisherAdapter.close();
			this._publisherAdapter = undefined;
		}
		this.clearHooks();
	}
}
