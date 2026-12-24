/**
 * Shared code for the other packages of testurio. Not part of the public interface: it may change
 * with every version.
 */

export * from "./codecs/codec.utils";
export { noteDeclaration, runAssertion } from "./components/base/assertion-runner";
export { checkBooleanOrObject } from "./components/base/component-options";
export { formatAddress } from "./components/base/component-roles";
export { connectFailure } from "./components/base/connection-traffic";
export type { Dispatch, DispatchOptions, HookDecision, StepContext } from "./components/base/dispatch.types";
export { type SafeStringifyOpts, safeStringify } from "./components/base/expect/safe-stringify";
export { HookIndex, typedMatcher } from "./components/base/hook-index";
export { ArrivalLog, stepLabel, stepOperation } from "./components/base/wait-message";
export * from "./components/datasource/adapter-options";
export { connectionError, driverText, hideSecrets, secretsOf } from "./components/datasource/driver-error";
export { ERRORS, type ErrorCode, WARNINGS, type WarningCode } from "./errors/catalogue";
export * from "./errors/checks";
export * from "./errors/create-error";
export { addPlace, type TestPlace } from "./errors/place";
export { isSecretField, redactText, redactValue } from "./errors/redact";
export { describeValue, shorten, shortList } from "./errors/shorten";
export { withLimit } from "./execution/time-limit";
