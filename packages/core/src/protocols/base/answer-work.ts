/**
 * What a protocol still has to do for an answer that it has checked, for example to read a stream. The server
 * waits for it, so that an error belongs to the hook of the answer.
 */

export interface AnswerWork {
	done: Promise<unknown>;
	/** Set for a body that may never end: gives it up */
	stop?: () => void;
}

const works = new WeakMap<object, AnswerWork>();

export function noteAnswerWork(answer: object, work: AnswerWork): void {
	works.set(answer, work);
}

/** undefined when nothing is left to do */
export function answerWork(answer: unknown): AnswerWork | undefined {
	return typeof answer === "object" && answer !== null ? works.get(answer) : undefined;
}
