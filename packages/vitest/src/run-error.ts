/** A mistake of the user: the message says all */
export class RunError extends Error {
	override readonly name = "RunError";
}
