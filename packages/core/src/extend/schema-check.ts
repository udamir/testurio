/** The automatic check of an event with the `schema` of the component */

import { validatePayload } from "../components/base/payload-validation";
import { createError } from "../errors/create-error";
import type { ErrorDetails } from "../errors/render";
import { toError } from "../utils";
import type { SchemaLike } from "../validation";
import { HIDDEN } from "./hide";
import type { Sent } from "./kit-params";
import { REASON, withoutNames } from "./secret";

interface Check {
	operation: string;
	schema?: SchemaLike;
	place: ErrorDetails;
}

/** ERR_VALIDATION without secrets, or undefined when the message has the form of the schema */
export function misfitOf(
	{ payload, event: { kind, options } }: Sent,
	{ operation, schema, place }: Check
): Error | undefined {
	if (!schema) return undefined;
	const about = { ...place, kind: "Auto-validation", operation, direction: kind };
	try {
		validatePayload(payload, { place: about, schema, known: [] });
		return undefined;
	} catch (reason) {
		if (options.secret) return createError("ERR_VALIDATION", { ...about, issues: REASON, actual: HIDDEN });
		return toError(withoutNames(reason));
	}
}
