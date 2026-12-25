/**
 * What AsyncClient and AsyncServer share: checks of a message, endings, and messages that nobody expected.
 */

import { isMessage } from "../../codecs/codec.utils";
import { isObject } from "../../errors/checks";
import { createError, createWarning, type TestWarning } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { describeValue, shorten } from "../../errors/shorten";
import { CodecError, type UsageError } from "../../errors/testurio-error";
import type { DisconnectReason, IAsyncProtocol, Message } from "../../protocols/base";
import type { Hook } from "./hook.types";
import { readThrown } from "./user-function";
import { describeAwaited, stepLabel } from "./wait-message";

/** Time that a protocol has to open a connection unless its option `timeout` says otherwise */
const DEFAULT_CONNECT_TIMEOUT = 5000;

/** The end of a connection that the other side does not confirm is not waited for any longer (ms) */
export const CLOSE_LIMIT = 50;

/** Longest text of an error in the list of what arrived */
const MAX_REASON_LENGTH = 80;

export interface ProtocolFacts {
	codec: string;
	/** Limit for opening a connection (ms) */
	timeout: number;
}

/** Options that a protocol may have, as far as messages and limits need them */
export function protocolFacts(protocol: IAsyncProtocol): ProtocolFacts {
	const options: unknown =
		"getOptions" in protocol && typeof protocol.getOptions === "function" ? protocol.getOptions() : undefined;
	const { codec, timeout } = isObject(options) ? options : {};
	return {
		codec: isObject(codec) ? String(codec.name) : "json",
		timeout: typeof timeout === "number" ? timeout : DEFAULT_CONNECT_TIMEOUT,
	};
}

/** ERR_MESSAGE_ENVELOPE for a value that is no message. A codec of the user may return anything. */
export function checkEnvelope(value: unknown, protocol: IAsyncProtocol, place: ErrorDetails): asserts value is Message {
	if (isMessage(value)) return;
	throw createError("ERR_MESSAGE_ENVELOPE", {
		...place,
		codec: protocolFacts(protocol).codec,
		actual: describeValue(value),
	});
}

/** Name of a message that could not be read, in the list of what arrived; undefined for every other error */
export function unreadableMessage(error: Error): string | undefined {
	if (!(error instanceof CodecError)) return undefined;
	return `unreadable message: ${shorten(error.message.split("\n")[0], MAX_REASON_LENGTH)}`;
}

/** What a strict wait step was started for has happened before */
export function strictOrderError({ step, takenAt }: Hook, place: ErrorDetails, alternative: string): UsageError {
	const elapsed = takenAt === undefined ? undefined : Math.max(1, Math.round(performance.now() - takenAt));
	return createError("ERR_STRICT_ORDER", {
		...place,
		awaited: describeAwaited(step),
		elapsed,
		method: step.type,
		alternative,
	});
}

/** Why a connection ended, in one line */
export function describeEnding({ error, code, message }: DisconnectReason): string {
	const told = error?.message.split("\n")[0] || [code, message].filter(Boolean).join(" ");
	return told || "the other side closed it";
}

/** Why no connection was made. Node reports one error for each address of a host name, and none for all of them. */
export function connectFailure(error: unknown): string {
	const cause = error instanceof AggregateError && !error.message ? error.errors[0] : error;
	return readThrown(cause).text.split("\n")[0];
}

interface Unexpected {
	kind: string;
	operation: string;
	count: number;
	nearest?: string;
}

/** Messages that no hook took, for the warnings of the test cases and for the text of a timeout */
export class UnexpectedMessages {
	/** Test cases that use the component */
	private readonly users = new Set<string>();
	/** Those that have registered a hook */
	private readonly ready = new Set<string>();
	/** Those that have started, also without the component */
	private readonly started = new Set<string>();
	private readonly byTestCase = new Map<string, Map<string, Unexpected>>();
	/** Types that arrived while no test case had a hook */
	private readonly early = new Set<string>();

	/** @param testCaseId - A test case that declares steps of the component */
	use(testCaseId: string | undefined): void {
		if (testCaseId !== undefined) this.users.add(testCaseId);
	}

	start(testCaseId: string): void {
		this.started.add(testCaseId);
	}

	hooksOf(testCaseId: string | undefined): void {
		if (testCaseId !== undefined) this.ready.add(testCaseId);
	}

	/** Test cases that use the component now */
	get testCaseIds(): ReadonlySet<string> {
		return this.users;
	}

	/** @param testCaseId - Set when it is known; without it the message counts for every one that uses the component */
	note(kind: string, operation: string, hooks: Iterable<Hook>, testCaseId?: string): void {
		if (this.ready.size === 0) this.early.add(operation);
		const others = this.users.size > 0 ? this.users : this.started;
		for (const id of testCaseId === undefined ? others : [testCaseId]) {
			const all = this.byTestCase.get(id) ?? new Map<string, Unexpected>();
			this.byTestCase.set(id, all);
			const known = all.get(operation);
			if (known) known.count++;
			else all.set(operation, { kind, operation, count: 1, nearest: describeNearest(hooks, id) });
		}
	}

	warnings(testCaseId: string, place: ErrorDetails): TestWarning[] {
		return [...(this.byTestCase.get(testCaseId)?.values() ?? [])].map((message) =>
			createWarning("WARN_UNEXPECTED_MESSAGE", { ...place, ...message })
		);
	}

	/** Details of a wait, with a hint when its message came before the test case could take it */
	explain(details: ErrorDetails | undefined, type: string | undefined): ErrorDetails | undefined {
		if (!details || type === undefined || details.hint || !this.early.has(type)) return details;
		return {
			...details,
			hint: `"${type}" arrived before the hooks of the test case were registered. Let a step of the test case cause it.`,
		};
	}

	end(testCaseId?: string): void {
		if (testCaseId === undefined) {
			for (const all of [this.users, this.ready, this.started, this.byTestCase]) all.clear();
		} else {
			for (const all of [this.users, this.ready, this.started, this.byTestCase]) all.delete(testCaseId);
		}
		if (this.ready.size === 0) this.early.clear();
	}
}

/** The first hook for the same type, and why it did not take the message */
function describeNearest(hooks: Iterable<Hook>, testCaseId: string): string | undefined {
	for (const { step, testCaseId: owner, taken } of hooks) {
		if (owner !== undefined && owner !== testCaseId) continue;
		return `${stepLabel(step)}, which ${taken ? "has its message already" : "did not accept it"}`;
	}
	return undefined;
}
