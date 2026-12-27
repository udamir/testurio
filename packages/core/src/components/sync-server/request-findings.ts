/**
 * What a server notes about a test case that does not fail it: requests that no hook answered, mocks that
 * can never answer, and answers whose stream did not end.
 */

import { createWarning, type TestWarning } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { answerKey } from "../base/base.component";
import type { Hook } from "../base/hook.types";
import type { Step } from "../base/step.types";
import { stepLabel } from "../base/wait-message";
import { byLikeness } from "./likeness";
import type { ServerHookParams } from "./request-matcher";

/** Types of requests that are kept for one test case */
const MAX_TYPES = 20;

interface Unexpected {
	count: number;
	unhandled?: string;
	nearest?: string;
}

interface Findings {
	unexpected: Map<string, Unexpected>;
	unreachable: TestWarning[];
	/** Operations by an answer whose body is still a stream that is read */
	open: Map<object, string>;
}

export class RequestFindings {
	private readonly byTestCase = new Map<string, Findings>();

	/** @param place - The component, for the texts */
	constructor(private readonly place: ErrorDetails) {}

	private of(testCaseId: string): Findings {
		let findings = this.byTestCase.get(testCaseId);
		if (!findings) {
			findings = { unexpected: new Map(), unreachable: [], open: new Map() };
			this.byTestCase.set(testCaseId, findings);
		}
		return findings;
	}

	/** @param request - Method and path, or the name of the operation */
	noteUnexpected(
		request: string,
		{ unhandled, testCaseIds, hooks }: { unhandled?: string; testCaseIds: Iterable<string>; hooks: Iterable<Hook> }
	): void {
		for (const id of testCaseIds) {
			const { unexpected } = this.of(id);
			const known = unexpected.get(request);
			if (known) known.count++;
			else if (unexpected.size < MAX_TYPES) {
				const own = [...hooks].filter((hook) => hook.persistent || hook.testCaseId === id);
				unexpected.set(request, { count: 1, unhandled, nearest: nearestHook(request, own) });
			}
		}
	}

	/** Of two mocks for the same requests in one test case the first gives all answers */
	checkReachable(step: Step, steps: readonly Step[]): void {
		const key = answerKey(step);
		if (key === undefined || step.testCaseId === undefined) return;
		const second = steps.indexOf(step);
		const first = steps.findIndex(
			(other) => other.component === step.component && other.type === step.type && answerKey(other) === key
		);
		if (first < 0 || first >= second) return;
		const { messageType: operation } = step.params as ServerHookParams;
		this.of(step.testCaseId).unreachable.push(
			createWarning("WARN_UNREACHABLE_MOCK", { ...this.place, operation, first: first + 1, second: second + 1 })
		);
	}

	/**
	 * The body of an answer is a stream, which may never end.
	 *
	 * @returns Call it when it has ended
	 */
	noteStream(answer: object, operation: string, testCaseIds: readonly string[]): () => void {
		for (const id of testCaseIds) this.of(id).open.set(answer, operation);
		return () => {
			for (const id of testCaseIds) this.byTestCase.get(id)?.open.delete(answer);
		};
	}

	warnings(testCaseId: string): TestWarning[] {
		const findings = this.byTestCase.get(testCaseId);
		if (!findings) return [];
		const unexpected = [...findings.unexpected].map(([operation, { count, unhandled, nearest }]) =>
			createWarning("WARN_UNEXPECTED_MESSAGE", {
				...this.place,
				count,
				kind: count === 1 ? "request" : "requests",
				operation,
				answer: unhandled && `, answered with ${unhandled}`,
				nearest: nearest ?? "none",
			})
		);
		const open = [...new Set(findings.open.values())].map((operation) =>
			createWarning("WARN_OPEN_STREAM", { ...this.place, operation })
		);
		return [...findings.unreachable, ...unexpected, ...open];
	}

	clear(testCaseId?: string): void {
		if (testCaseId === undefined) this.byTestCase.clear();
		else this.byTestCase.delete(testCaseId);
	}
}

/** `onRequest("getType") for GET /type` */
function nearestHook(request: string, hooks: readonly Hook[]): string | undefined {
	const labels = new Map<string, string>();
	for (const { step, messageTypes } of hooks) {
		if (step.type === "onResponse") continue;
		const { messageType, options } = step.params as ServerHookParams;
		const { method, path } = Object(options);
		const route = messageTypes?.[0] ?? (method && path ? `${method} ${path}` : messageType);
		if (!labels.has(route)) {
			labels.set(route, route === messageType ? stepLabel(step) : `${stepLabel(step)} for ${route}`);
		}
	}
	const [nearest] = byLikeness(request, [...labels.keys()]);
	return nearest === undefined ? undefined : labels.get(nearest);
}
