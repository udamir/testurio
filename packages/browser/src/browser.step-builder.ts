/**
 * What `t.use(browser)` gives. It makes steps and runs nothing.
 */

import {
	type BaseHookBuilder,
	BaseStepBuilder,
	type Component,
	type ITestCaseContext,
	isObject,
	PayloadHookBuilder,
	type Step,
	type StepData,
} from "testurio/internal";
import { OwnWork, type PageParts } from "./page-call.js";
import { PageStep, pageSteps, type StepSink } from "./page-steps.js";
import type {
	AnsweredDialog,
	BrowserSteps,
	DialogHook,
	DialogInfo,
	ElementFinder,
	PageDefinition,
	PageErrorHook,
	PagePath,
	RunStep,
	StepsOf,
	Tab,
} from "./types.js";

/** Name of the cookie that tells the requests of test cases apart */
export const MARK = "testurio-test";

class RunBuilder<T> extends PayloadHookBuilder<T> implements RunStep<T> {}

/** The parameters of an `onDialog()` step */
export class DialogParams {
	accept = false;
	/** For a prompt, or a function that gives it */
	text?: unknown;

	constructor(readonly matcher?: (dialog: DialogInfo) => boolean) {}
}

class DialogBuilder extends PayloadHookBuilder<DialogInfo> implements DialogHook {
	accept(text?: string | (() => string)): AnsweredDialog {
		return this.setParam("accept", true).setParam("text", text);
	}

	dismiss(): AnsweredDialog {
		return this.setParam("accept", false);
	}
}

export class PageErrorParams {
	constructor(readonly matcher?: (error: Error) => boolean) {}
}

class PageErrorBuilder extends PayloadHookBuilder<Error> implements PageErrorHook {}

type Marks = Component & { markOf(testCaseId: string | undefined): string };

export class BrowserStepBuilder extends BaseStepBuilder implements BrowserSteps {
	readonly sent: (request: object) => boolean;

	constructor(context: ITestCaseContext, browser: Marks) {
		super(context, browser);
		const cookie = `${MARK}=${browser.markOf(this.testCaseId)}`;
		this.sent = (request) => {
			const headers = "headers" in request && request.headers;
			const values = isObject(headers) ? [headers.cookie].flat() : [];
			return values.some((value) => typeof value === "string" && value.split("; ").includes(cookie));
		};
	}

	page<P extends PagePath | undefined, E extends Record<string, ElementFinder>>(
		definition: PageDefinition<P, E>
	): StepsOf<P, E>;
	page(definition: PageParts): unknown {
		const sink: StepSink = {
			add: (description, call) => this.add({ type: "browser", description, params: call, mode: "action" }, PageStep),
			argumentsOf: (method) => this.argumentsOf(method),
		};
		return pageSteps(sink, definition);
	}

	run<T>(description: string, work: (tab: Tab) => T | Promise<T>): RunStep<T> {
		const check = this.argumentsOf("run");
		check.name("description", description);
		check.callback("work", work);
		return this.add(
			{ type: "run", description, params: new OwnWork(description, work), mode: "action" },
			RunBuilder<T>
		);
	}

	onDialog(options?: { matcher?: (dialog: DialogInfo) => boolean }): DialogHook {
		this.argumentsOf("onDialog").hookOptions(options);
		return this.add({ type: "onDialog", params: new DialogParams(options?.matcher), mode: "hook" }, DialogBuilder);
	}

	onPageError(options?: { matcher?: (error: Error) => boolean }): PageErrorHook {
		this.argumentsOf("onPageError").hookOptions(options);
		return this.add(
			{ type: "onPageError", params: new PageErrorParams(options?.matcher), mode: "hook" },
			PageErrorBuilder
		);
	}

	private add<B extends BaseHookBuilder>(data: Omit<StepData, "handlers">, Builder: new (step: Step) => B): B {
		return this.registerStep({ ...data, handlers: [] }, Builder);
	}
}
