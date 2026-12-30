/**
 * Error classes. Every error of testurio is a TesturioError with a stable code.
 */

import { formatSourceFrame, type SourceFrame } from "../components/base/expect/source-frame";
import type { ErrorCode } from "./catalogue";
import { redactPair, redactText } from "./redact";
import { type ErrorDetails, plainDetails, renderError } from "./render";
import { describeValue } from "./shorten";

export interface TesturioErrorOptions {
	code?: ErrorCode;
	/** Plain values, or values that are printed as short texts */
	details?: ErrorDetails;
	/** The original error */
	cause?: unknown;
}

/**
 * The mark of each class of testurio, by the class. Two copies of testurio in one process, for example its ESM and its
 * CommonJS format, have two classes with one mark, so that `instanceof` works for the errors of both.
 */
const MARKS = new Map<unknown, symbol>();

function isInstance(type: object, value: unknown): boolean {
	const mark = MARKS.get(type);
	// A class that a user has derived has no mark
	if (!mark) return Function.prototype[Symbol.hasInstance].call(type, value);
	if (typeof value !== "object" || value === null) return false;
	// The marks are on the prototypes: nothing is read from the value itself, whose fields may throw
	const prototype: object | null = Object.getPrototypeOf(value);
	return prototype !== null && Reflect.has(prototype, mark);
}

export class TesturioError extends Error {
	static [Symbol.hasInstance](value: unknown): boolean {
		// biome-ignore lint/complexity/noThisInStatic: the class on the right of instanceof, also a derived one
		return isInstance(this, value);
	}

	/** Stable, in contrast to the text */
	readonly code: ErrorCode;
	/** Values of the text. They can be serialised and hold no secrets. */
	details: Record<string, unknown>;

	constructor(message: string, options: TesturioErrorOptions = {}) {
		super(redactText(message), options.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "TesturioError";
		this.code = options.code ?? "ERR_INTERNAL";
		this.details = plainDetails(options.details ?? {});
	}

	/**
	 * Add what the layer that threw did not know, usually the component. Known details stay, and
	 * only a text of the catalogue is written again.
	 * @internal
	 */
	withPlace(place: ErrorDetails): this {
		const isFromCatalogue = this.message === renderError(this.code, this.details);
		this.details = { ...plainDetails(place), ...this.details };
		if (isFromCatalogue) setMessage(this, renderError(this.code, this.details));
		return this;
	}
}

/** The stack holds a copy of the message, both have to change */
export function setMessage(error: Error, message: string): void {
	const stack = error.stack?.replace(error.message, () => message);
	error.message = message;
	if (stack !== undefined) error.stack = stack;
}

/** The test or the configuration is wrong */
export class UsageError extends TesturioError {
	constructor(message: string, options?: TesturioErrorOptions) {
		super(message, options);
		this.name = "UsageError";
	}
}

/** Network, broker or process */
export class TransportError extends TesturioError {
	constructor(message: string, options?: TesturioErrorOptions) {
		super(message, options);
		this.name = "TransportError";
	}
}

export interface AssertionFailedOptions extends TesturioErrorOptions {
	expected?: unknown;
	actual?: unknown;
	/** Place of the check in the test */
	sourceLocation?: SourceFrame;
}

/** A check of the test failed */
export class AssertionFailedError extends TesturioError {
	readonly expected?: unknown;
	readonly actual?: unknown;
	readonly sourceLocation?: SourceFrame;

	constructor(message: string, options: AssertionFailedOptions = {}) {
		super(message, { ...options, code: options.code ?? "ERR_ASSERTION" });
		this.name = "AssertionFailedError";
		this.expected = options.expected;
		this.actual = options.actual;
		this.sourceLocation = options.sourceLocation;
	}
}

export interface ExpectAssertionErrorParams {
	operator: string;
	expected: unknown;
	/** `expected` as the message shows it, when that is not its plain text */
	expectedText?: string;
	actual: unknown;
	diff?: string;
	sourceLocation?: SourceFrame;
	description?: string;
	/** What the matcher can check, when `actual` is something else */
	needed?: string;
}

/** Expected and received value of expect(). They are longer than in other messages, because the test is about them. */
const EXPECT_VALUE_LENGTH = 400;

/** A matcher of expect() failed */
export class ExpectAssertionError extends AssertionFailedError {
	readonly operator: string;
	readonly diff?: string;
	readonly description?: string;

	constructor(params: ExpectAssertionErrorParams, options: TesturioErrorOptions = {}) {
		const code = options.code ?? (params.needed ? "ERR_MATCHER_TYPE" : "ERR_EXPECT");
		const details = options.details ?? expectDetails(params);
		super(renderError(code, details), { ...options, ...params, code, details });
		this.name = "ExpectAssertionError";
		this.operator = params.operator;
		this.diff = params.diff;
		this.description = params.description;
	}
}

function expectDetails(params: ExpectAssertionErrorParams): ErrorDetails {
	const { operator, diff, sourceLocation, description, needed } = params;
	// Two hidden texts of bytes may be the same
	const areBytes = params.expected instanceof Uint8Array && params.actual instanceof Uint8Array;
	const { expected: wanted, actual } = areBytes ? redactPair(params.expected, params.actual) : params;
	const common = {
		operator,
		actual: describeValue(actual, EXPECT_VALUE_LENGTH),
		sourceLocation: sourceLocation && formatSourceFrame(sourceLocation),
	};
	if (needed) return { ...common, needed, type: typeName(actual) };
	const expected = params.expectedText ?? describeValue(wanted, EXPECT_VALUE_LENGTH);
	return { ...common, expected, diff: diff && `\n${diff}`, description };
}

function typeName(value: unknown): string {
	if (value === null) return "null";
	return Array.isArray(value) ? "array" : typeof value;
}

/** A payload does not pass its schema */
export class ValidationError extends TesturioError {
	readonly componentName: string;
	readonly operationId: string;
	readonly direction: string;

	constructor(
		message: string,
		options: TesturioErrorOptions & { componentName: string; operationId: string; direction: string }
	) {
		const { componentName: component, operationId: operation, direction } = options;
		super(message, {
			...options,
			code: options.code ?? "ERR_VALIDATION",
			details: { component, operation, direction, ...options.details },
		});
		this.name = "ValidationError";
		this.componentName = component;
		this.operationId = operation;
		this.direction = direction;
	}
}

/**
 * Codec operation type
 */
export type CodecOperation = "encode" | "decode";

/**
 * Error thrown when codec encoding or decoding fails.
 *
 * Provides detailed information about the failure including
 * the codec name, operation type, and original error.
 *
 * @example
 * ```typescript
 * try {
 *   const message = codec.decode(invalidData);
 * } catch (error) {
 *   if (error instanceof CodecError) {
 *     console.log(`Codec ${error.codecName} failed to ${error.operation}`);
 *     console.log(`Original error: ${error.cause}`);
 *   }
 * }
 * ```
 */
export class CodecError extends TesturioError {
	/** Name of the codec that failed */
	readonly codecName: string;

	/** Operation that failed ("encode" or "decode") */
	readonly operation: CodecOperation;

	/** The data that caused the error. May be truncated for large payloads. */
	readonly data?: unknown;

	/** The original error that caused this error */
	declare cause?: Error;

	constructor(
		message: string,
		codecName: string,
		operation: CodecOperation,
		options: TesturioErrorOptions & { cause?: Error; data?: unknown } = {}
	) {
		super(message, {
			...options,
			code: options.code ?? (operation === "encode" ? "ERR_ENCODE" : "ERR_DECODE"),
			details: { codec: codecName, ...options.details },
		});
		this.name = "CodecError";
		this.codecName = codecName;
		this.operation = operation;
		this.data = options.data;
	}

	/**
	 * Create a CodecError for an encode operation failure
	 */
	static encodeError(codecName: string, cause: Error, data?: unknown): CodecError {
		return CodecError.fromCause("ERR_ENCODE", codecName, "encode", cause, data);
	}

	/**
	 * Create a CodecError for a decode operation failure
	 */
	static decodeError(codecName: string, cause: Error, data?: unknown): CodecError {
		return CodecError.fromCause("ERR_DECODE", codecName, "decode", cause, data);
	}

	private static fromCause(
		code: ErrorCode,
		codec: string,
		operation: CodecOperation,
		cause: Error,
		data: unknown
	): CodecError {
		const details = plainDetails({
			codec,
			reason: cause.message,
			data: data === undefined ? undefined : describeValue(data),
		});
		return new CodecError(renderError(code, details), codec, operation, { code, details, cause, data });
	}
}

/**
 * Timeout error for wait operations.
 */
export class TimeoutError extends TesturioError {
	constructor(message: string, options: TesturioErrorOptions = {}) {
		super(message, { ...options, code: options.code ?? "ERR_STEP_TIMEOUT" });
		this.name = "TimeoutError";
	}
}

/**
 * Error thrown by `runWithRetry` when the overall timeout elapses without the
 * predicate returning false. Carries diagnostic context.
 */
export class RetryTimeoutError extends TimeoutError {
	readonly attempts: number;
	readonly elapsedMs: number;
	readonly lastResult: unknown;
	readonly lastError: Error | undefined;

	constructor(
		attempts: number,
		elapsedMs: number,
		lastResult: unknown,
		lastError: Error | undefined,
		description: string,
		options: TesturioErrorOptions = {}
	) {
		const details = plainDetails(
			options.details ?? {
				attempts,
				elapsedMs,
				lastResult: lastResult === undefined ? undefined : describeValue(lastResult),
				lastError: lastError?.message,
				target: description,
			}
		);
		super(renderError("ERR_RETRY_TIMEOUT", details), {
			cause: lastError,
			...options,
			code: "ERR_RETRY_TIMEOUT",
			details,
		});
		this.name = "RetryTimeoutError";
		this.attempts = attempts;
		this.elapsedMs = elapsedMs;
		this.lastResult = lastResult;
		this.lastError = lastError;
	}
}

/**
 * Signals that a message shall be dropped. Never reaches the user.
 * @internal
 */
export class DropMessageError extends TesturioError {
	constructor() {
		super("Message dropped by hook");
		this.name = "DropMessageError";
	}
}

const CLASSES = {
	TesturioError,
	UsageError,
	TransportError,
	AssertionFailedError,
	ExpectAssertionError,
	ValidationError,
	CodecError,
	TimeoutError,
	RetryTimeoutError,
	DropMessageError,
};
for (const [name, type] of Object.entries(CLASSES)) {
	const mark = Symbol.for(`testurio.${name}`);
	MARKS.set(type, mark);
	Object.defineProperty(type.prototype, mark, { value: true });
}
