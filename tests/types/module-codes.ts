/**
 * T-18: codes of modules in the public types, and the code of a user that reads codes, as § Migration says.
 * Compiled by public-api.test.ts and by the typecheck of the repository.
 */

import { type ErrorCode, type TesturioError, type TestWarning, UsageError, type WarningCode } from "testurio";

/** Compiles as before */
export function codeOf(error: TesturioError): ErrorCode {
	const code: ErrorCode = error.code;
	return code;
}

export const ofModule: ErrorCode = "shell/EXIT";
export const warningOfModule: WarningCode = "shell/SLOW";
export const made = () => new UsageError("The shell ended.", { code: "shell/EXIT" });

// @ts-expect-error a mistyped built-in code
export const mistyped: ErrorCode = "ERR_UNKOWN";
// @ts-expect-error a mistyped built-in warning
export const mistypedWarning: WarningCode = "WARN_UNUSED";

export function isMistyped(error: TesturioError): boolean {
	// @ts-expect-error no code is written like this
	return error.code === "ERR_UNKOWN";
}

/** A text for each code of testurio, and none for those of modules */
export function fromFullTable(
	hints: Record<Exclude<WarningCode, `${string}/${string}`>, string>,
	warning: TestWarning
): string {
	// @ts-expect-error codes of modules come there too
	return hints[warning.code];
}

export function fromPartialTable(hints: Partial<Record<WarningCode, string>>, warning: TestWarning): string {
	return hints[warning.code] ?? "see the message";
}

/** It compiles as before. For a code of a module it gives undefined, so § Migration says to use Partial */
export function fromRecord(hints: Record<WarningCode, string>, warning: TestWarning): string {
	return hints[warning.code];
}
