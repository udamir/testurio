/**
 * What a wait step tells when it does not get its message.
 */

import type { ErrorDetails } from "../../errors/render";
import { describeValue, shortList } from "../../errors/shorten";
import type { Hook } from "./hook.types";
import type { Step } from "./step.types";

/** Types whose name and sample are kept for one test case */
const MAX_TYPES = 50;

interface Arrival {
	type: string;
	count: number;
	/** Short text of the first payload, empty when it is not known */
	sample: string;
	/** Wait step that took the last one */
	takenBy?: Step;
}

/** Messages that arrived during one test case, counted by type */
export class ArrivalLog {
	private readonly byType = new Map<string, Arrival>();
	/** Messages of further types */
	more = 0;

	get arrivals(): Arrival[] {
		return [...this.byType.values()];
	}

	get(type: string): Arrival | undefined {
		return this.byType.get(type);
	}

	note(type: string, payload?: unknown): void {
		const known = this.byType.get(type);
		if (known) known.count++;
		else if (this.byType.size >= MAX_TYPES) this.more++;
		else this.byType.set(type, { type, count: 1, sample: payload === undefined ? "" : describeValue(payload) });
	}

	noteTaken(type: string, step: Step): void {
		const arrival = this.byType.get(type);
		if (arrival) arrival.takenBy = step;
	}
}

/** Name of the message or topic that a step is about */
export function stepOperation({ params }: Step): string | undefined {
	if (typeof params !== "object" || params === null) return undefined;
	const { messageType, eventType, topic } = params as Record<string, unknown>;
	const name = messageType ?? eventType ?? topic;
	return typeof name === "string" ? name : undefined;
}

/** What a step is about: its message, or the link of a connection */
function stepSubject(step: Step): string | undefined {
	const linkId = Object(step.params).linkId as unknown;
	return stepOperation(step) ?? (typeof linkId === "string" ? linkId : undefined);
}

/** waitEvent("pong") */
export function stepLabel(step: Step): string {
	const operation = stepSubject(step);
	return `${step.type}(${operation === undefined ? "" : `"${operation}"`})`;
}

/** event "pong" */
export function describeAwaited(step: Step): string {
	const [, noun = step.type] = /^(?:wait|on)([A-Z]\w*)$/.exec(step.type) ?? [];
	const operation = stepSubject(step);
	return noun.charAt(0).toLowerCase() + noun.slice(1) + (operation === undefined ? "" : ` "${operation}"`);
}

/** Details of ERR_WAIT_TIMEOUT that name the message, what came instead and why the hook did not take it */
export function describeWait(hook: Hook, log: ArrivalLog | undefined, steps: readonly Step[] = []): ErrorDetails {
	const { step } = hook;
	const label = stepLabel(step);
	const type = stepOperation(step);
	const arrival = type === undefined ? undefined : log?.get(type);
	const details = { awaited: describeAwaited(step), arrived: describeArrived(log, arrival) };

	if (arrival?.takenBy) {
		const number = steps.indexOf(arrival.takenBy) + 1;
		const taker = stepLabel(arrival.takenBy);
		return {
			...details,
			nearest: `${taker}${number ? ` in step ${number}` : ""} took it`,
			hint: `${number ? `step ${number} ` : ""}${taker} took it. Every wait step needs its own message.`,
		};
	}
	if (arrival) {
		const reason = hook.matcherError ? `threw ${hook.matcherError.reason}` : "did not accept it";
		return { ...details, nearest: `${label} itself, but its matcher ${reason}` };
	}
	const cause = findLaterCause(step, type, steps);
	if (cause)
		return {
			...details,
			hint: `${step.type === "waitRequest" ? "use onRequest(), or " : ""}move ${label} behind step ${steps.indexOf(cause) + 1} ${stepLabel(cause)}, which causes it.`,
		};
	if (type !== undefined && log?.arrivals.length)
		return { ...details, hint: "check the name, and that the other side sends it." };
	return details;
}

/** Steps that cause what a wait for a connection waits for */
const CAUSES: Record<string, string> = { waitConnection: "connect", waitDisconnect: "disconnect" };

function findLaterCause(step: Step, type: string | undefined, steps: readonly Step[]): Step | undefined {
	const position = steps.indexOf(step);
	if (position < 0) return undefined;
	const cause = CAUSES[step.type];
	// The message itself, or one that a mock answers with it
	const types = new Set(type === undefined ? [] : [type]);
	for (const other of steps) {
		const answers = other.handlers.some(({ params }) => type !== undefined && Object(params).eventType === type);
		const operation = answers ? stepOperation(other) : undefined;
		if (operation !== undefined) types.add(operation);
	}
	return steps
		.slice(position + 1)
		.find((later) => later.mode === "action" && (later.type === cause || types.has(stepOperation(later) ?? "")));
}

/** Messages of the awaited type come first, with the value that was not accepted */
function describeArrived(log: ArrivalLog | undefined, awaited: Arrival | undefined): string {
	if (!log?.arrivals.length) return "nothing";
	const others = log.arrivals.filter((arrival) => arrival !== awaited);
	const texts = others.map(({ type, count }) => `"${type}" (${count})`);
	if (awaited) {
		const { type, count, sample } = awaited;
		texts.unshift(`"${type}" (${count})${sample && `, the first was ${sample}`}`);
	}
	return shortList(texts, texts.length + log.more);
}
