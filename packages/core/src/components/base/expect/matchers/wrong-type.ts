import { ExpectAssertionError } from "../expect-assertion-error";
import { captureSourceFrame } from "../source-frame";

/** The matcher cannot check a value of this type */
export function wrongType(operator: string, needed: string, actual: unknown): ExpectAssertionError {
	const sourceLocation = captureSourceFrame(wrongType);
	return new ExpectAssertionError({ operator, needed, expected: undefined, actual, sourceLocation });
}
