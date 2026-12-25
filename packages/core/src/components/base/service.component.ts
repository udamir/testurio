/**
 * Service Component - Base class for protocol-based components.
 */

import { createWarning, type TestWarning } from "../../errors/create-error";
import { TesturioError } from "../../errors/testurio-error";
import type { IBaseProtocol, MessageDirection } from "../../protocols/base";
import { BaseComponent } from "./base.component";
import type { PayloadMatcher } from "./base.types";
import { createMessageMatcher } from "./base.utils";
import type { Step } from "./step.types";

export abstract class ServiceComponent<
	P extends IBaseProtocol = IBaseProtocol,
	TStepBuilder = unknown,
> extends BaseComponent<TStepBuilder> {
	readonly protocol: P;
	/** Warnings about messages of each test case, by their text */
	private readonly messageWarnings = new Map<string, Map<string, TestWarning>>();

	constructor(name: string, protocol: P) {
		super(name);
		this.protocol = protocol;
	}

	// =========================================================================
	// Outgoing Messages
	// =========================================================================

	/** Let the protocol check a message of the user. One of init() concerns all test cases that run now. */
	protected checkOutgoing(
		testCaseId: string | undefined,
		{ operation, direction, message }: { operation: string; direction: MessageDirection; message: unknown }
	): void {
		try {
			const unknown = this.protocol.checkMessage?.(operation, direction, message);
			if (!unknown) return;
			const warning = createWarning("WARN_UNKNOWN_FIELD", { ...this.place(), operation, ...unknown });
			for (const id of testCaseId === undefined ? this.runningTestCases : [testCaseId]) {
				const known = this.messageWarnings.get(id) ?? new Map<string, TestWarning>();
				this.messageWarnings.set(id, known.set(warning.message, warning));
			}
		} catch (error) {
			throw error instanceof TesturioError ? error.withPlace(this.place()) : error;
		}
	}

	getWarnings(testCaseId: string): readonly TestWarning[] {
		return [...(this.messageWarnings.get(testCaseId)?.values() ?? [])];
	}

	clearHooks(testCaseId?: string): void | Promise<void> {
		if (testCaseId) this.messageWarnings.delete(testCaseId);
		else this.messageWarnings.clear();
		return super.clearHooks(testCaseId);
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	/**
	 * Default hook matcher using messageType and optional payload matcher.
	 * Override in subclasses for component-specific matching logic.
	 */
	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		const params = step.params as {
			messageType?: string;
			traceId?: string;
			matcher?: PayloadMatcher | ((payload: unknown) => boolean);
		};

		const messageType = params.messageType ?? "";

		let payloadMatcher: PayloadMatcher | undefined;
		if (params.traceId) {
			payloadMatcher = { type: "traceId", value: params.traceId };
		} else if (params.matcher) {
			if (typeof params.matcher === "function") {
				payloadMatcher = { type: "function", fn: params.matcher };
			} else {
				payloadMatcher = params.matcher;
			}
		}

		return createMessageMatcher(messageType, payloadMatcher) as (message: unknown) => boolean;
	}
}
