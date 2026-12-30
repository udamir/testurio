/**
 * Errors that components noticed outside of the steps, for example in the handler of a server.
 */

import type { Component, UnhandledError } from "../components/base/base.types";

export interface NoticedError extends UnhandledError {
	component: Component;
}

export class UnhandledErrors {
	/** Those from before */
	private readonly known: ReadonlySet<Error>;

	/** @param testCaseId - undefined for init() and stop() */
	constructor(
		private readonly components: readonly Component[],
		private readonly testCaseId?: string
	) {
		// Scoped, so that a parallel test case keeps its errors
		if (testCaseId !== undefined) for (const component of components) component.clearUnhandledErrors?.(testCaseId);
		this.known = new Set(components.flatMap(entriesOf).map(({ error }) => error));
	}

	/**
	 * Those that stay failures, whatever happens next. A proxy hears of an ending before the client behind it: until the
	 * client has seen it, nobody knows whether it was expected.
	 */
	certain(): NoticedError[] {
		const hasClient = this.components.some((component) => component.getExpectedEndings);
		return this.collect().filter(({ ending }) => ending === undefined || !hasClient);
	}

	/** Errors of this test case, and those that belong to no test case */
	collect(): NoticedError[] {
		// What a proxy reports of an ending that a client behind it expected is no failure
		const expected = this.components.flatMap((component) => component.getExpectedEndings?.() ?? []);
		const take = (ending: string | undefined): boolean => {
			const index = ending === undefined ? -1 : expected.indexOf(ending);
			if (index >= 0) expected.splice(index, 1);
			return index >= 0;
		};
		// Of these, a proxy has no failure for the endings that it made itself or expected
		for (const settled of this.components.flatMap((component) => component.getSettledEndings?.() ?? [])) take(settled);

		const entries = this.components.flatMap((component) =>
			entriesOf(component).map((entry) => ({ ...entry, component }))
		);
		return entries.filter(({ error, testCaseId, ending }) => {
			if (this.known.has(error) || take(ending)) return false;
			return testCaseId === undefined || testCaseId === this.testCaseId;
		});
	}
}

function entriesOf(component: Component) {
	return component.getUnhandledErrorEntries?.() ?? [];
}
