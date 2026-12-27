/**
 * What a protocol still has to do for an answer that it has checked, for example to read a stream. The server
 * waits for it, so that an error belongs to the hook of the answer.
 */

const works = new WeakMap<object, Promise<unknown>>();

export function noteAnswerWork(answer: object, work: Promise<unknown>): void {
	works.set(answer, work);
}

/** undefined when nothing is left to do */
export function answerWork(answer: unknown): Promise<unknown> | undefined {
	return typeof answer === "object" && answer !== null ? works.get(answer) : undefined;
}
