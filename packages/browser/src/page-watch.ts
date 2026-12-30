/**
 * What happens in a page without a step: dialogs, errors, connections that fail, another origin.
 */

import type { BrowserContext, Dialog, Page } from "playwright";
import type { TestWarning } from "testurio";
import { createWarning, type ErrorDetails } from "testurio/internal";
import { originOf } from "./page-call.js";

/** An event stream without an answer for so long is a problem (ms). Less than the end of a test case waits. */
const STREAM_LIMIT = 800;

/** What the component does with the events of a page */
export interface PageEvents {
	/** Answers the dialog; false when no hook took it */
	onDialog(dialog: Dialog): Promise<boolean>;
	/** false when no hook took it */
	onPageError(error: Error): boolean;
	/** The end of the test case waits for this work */
	track(work: Promise<unknown>): void;
	/** Something outside of the steps went wrong: the test case is broken */
	fail(error: unknown): void;
}

/** An address without what may be secret in it */
function plainAddress(address: string): string {
	const { protocol, host, pathname } = new URL(address);
	return `${protocol}//${host}${pathname}`;
}

export class PageWatch {
	/** By their text: a page may repeat an error all the time */
	private readonly found = new Map<string, TestWarning>();
	/** Event streams without an answer, by their request */
	private readonly silent = new Map<object, string>();
	/** An origin that a check has confirmed: the test wants to be there */
	private confirmed?: string;

	constructor(
		private readonly place: ErrorDetails,
		/** Origin of the tested system */
		private readonly origin: string,
		private readonly events: PageEvents
	) {}

	start(context: BrowserContext, page: Page): void {
		context.on("dialog", (dialog) => this.events.track(this.answer(dialog)));
		page.on("pageerror", (error) => {
			if (this.events.onPageError(error)) return;
			this.note(createWarning("WARN_PAGE_ERROR", { ...this.place, errorName: error.name, reason: error.message }));
		});
		page.on("crash", () => this.events.fail(new Error("The page has crashed")));
		page.on("websocket", (socket) =>
			socket.on("socketerror", (reason) => {
				const details = { ...this.place, kind: "WebSocket", address: plainAddress(socket.url()), reason };
				this.note(createWarning("WARN_PAGE_CONNECTION", details));
			})
		);
		context.on("request", (request) => {
			if (request.resourceType() !== "eventsource") return;
			const answer = request.response().then(
				() => this.silent.delete(request),
				() => {}
			);
			// Not longer than until the request is so old: a slow stream is no warning
			const timer = Promise.withResolvers<void>();
			const timeout = setTimeout(() => {
				this.silent.set(request, plainAddress(request.url()));
				timer.resolve();
			}, STREAM_LIMIT);
			this.events.track(Promise.race([answer, timer.promise]).finally(() => clearTimeout(timeout)));
		});
	}

	private async answer(dialog: Dialog): Promise<void> {
		try {
			if (await this.events.onDialog(dialog)) return;
			// As Playwright does it when nobody listens. A page that asks before it is left could not be left otherwise.
			const isLeaving = dialog.type() === "beforeunload";
			await (isLeaving ? dialog.accept() : dialog.dismiss());
			const details = { kind: dialog.type(), text: dialog.message(), answer: isLeaving ? "accepted" : "dismissed" };
			this.note(createWarning("WARN_UNEXPECTED_DIALOG", { ...this.place, ...details }));
		} catch (error) {
			this.events.fail(error);
		}
	}

	note(warning: TestWarning): void {
		this.found.set(warning.message, warning);
	}

	/** toHaveURL() has passed */
	confirm(page: Page): void {
		this.confirmed = originOf(page);
	}

	warnings(page: Page): readonly TestWarning[] {
		const streams = [...this.silent.values()].map((address) => {
			const reason = `no answer within ${STREAM_LIMIT} ms`;
			return createWarning("WARN_PAGE_CONNECTION", { ...this.place, kind: "event stream", address, reason });
		});
		const origin = originOf(page);
		const hasLeft = origin !== undefined && origin !== this.origin && origin !== this.confirmed;
		const left = { ...this.place, address: hasLeft && plainAddress(page.url()), target: this.origin };
		return [...this.found.values(), ...streams, ...(hasLeft ? [createWarning("WARN_PAGE_LEFT", left)] : [])];
	}
}
