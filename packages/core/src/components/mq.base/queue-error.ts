/**
 * Errors of a message queue adapter.
 */

import { createError } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { TesturioError } from "../../errors/testurio-error";
import { readThrown } from "../base/user-function";

/** What the adapter threw, with the component and the topic. An error of testurio keeps its code. */
export function queueError(code: "ERR_PUBLISH" | "ERR_SUBSCRIBE", place: ErrorDetails, cause: unknown): TesturioError {
	if (cause instanceof TesturioError) return cause.withPlace(place);
	return createError(code, { ...place, reason: readThrown(cause).text }, { cause });
}
