import { type CatalogueCode, type CatalogueWarning, ERRORS, type WarningCode } from "./catalogue";
import { type ErrorDetails, plainDetails, renderError, renderWarning } from "./render";
import {
	AssertionFailedError,
	CodecError,
	ExpectAssertionError,
	RetryTimeoutError,
	TesturioError,
	type TesturioErrorOptions,
	TimeoutError,
	TransportError,
	UsageError,
	ValidationError,
} from "./testurio-error";

interface ErrorTypes {
	TesturioError: TesturioError;
	UsageError: UsageError;
	TransportError: TransportError;
	AssertionFailedError: AssertionFailedError;
	ExpectAssertionError: ExpectAssertionError;
	ValidationError: ValidationError;
	CodecError: CodecError;
	TimeoutError: TimeoutError;
	RetryTimeoutError: RetryTimeoutError;
}

interface CreateOptions extends TesturioErrorOptions {
	details: ErrorDetails;
}

const toError = (value: unknown) => (value instanceof Error ? value : undefined);

const CREATE: { [T in keyof ErrorTypes]: (message: string, options: CreateOptions) => ErrorTypes[T] } = {
	TesturioError: (message, options) => new TesturioError(message, options),
	UsageError: (message, options) => new UsageError(message, options),
	TransportError: (message, options) => new TransportError(message, options),
	AssertionFailedError: (message, options) => new AssertionFailedError(message, options),
	ExpectAssertionError: (_, options) => {
		const { operator, expected, actual } = options.details;
		return new ExpectAssertionError({ operator: String(operator), expected, actual }, options);
	},
	ValidationError: (message, options) => {
		const { component, operation, direction } = options.details;
		return new ValidationError(message, {
			...options,
			componentName: String(component),
			operationId: String(operation),
			direction: String(direction),
		});
	},
	CodecError: (message, options) => {
		const operation = options.code === "ERR_ENCODE" ? "encode" : "decode";
		return new CodecError(message, String(options.details.codec), operation, {
			...options,
			cause: toError(options.cause),
		});
	},
	TimeoutError: (message, options) => new TimeoutError(message, options),
	RetryTimeoutError: (_, options) => {
		const { attempts, elapsedMs, lastResult, target } = options.details;
		const lastError = toError(options.cause);
		return new RetryTimeoutError(Number(attempts), Number(elapsedMs), lastResult, lastError, String(target), options);
	},
};

/**
 * An error of the catalogue. `details` are the fields of its text: texts are shown as they are,
 * so a value of the user has to go through describeValue() first.
 */
export function createError<C extends CatalogueCode>(
	code: C,
	details: ErrorDetails,
	options: { cause?: unknown } = {}
): ErrorTypes[(typeof ERRORS)[C]["type"]] {
	const plain = plainDetails(details);
	const type: (typeof ERRORS)[C]["type"] = ERRORS[code].type;
	return CREATE[type](renderError(code, plain), { code, details: plain, cause: options.cause });
}

/** Something that does not fail the test, but should be known */
export interface TestWarning {
	code: WarningCode;
	message: string;
	details: Record<string, unknown>;
}

export function createWarning(code: CatalogueWarning, details: ErrorDetails): TestWarning {
	const plain = plainDetails(details);
	return { code, message: renderWarning(code, plain), details: plain };
}
