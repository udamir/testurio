/**
 * Shows what runs, from the events of Vitest.
 */

import type { ReportedHookContext, TestCase, TestModule } from "vitest/node";
import type { StepArtifact } from "../messages";
import { renderLive } from "./render";
import { LiveScreen, type ScreenOptions } from "./screen";
import { LiveState } from "./state";

const ACTIONS = new Map([
	["beforeAll", "starting components"],
	["afterAll", "stopping components"],
]);

/** For one run of Vitest */
export class LiveView {
	private readonly state = new LiveState();
	private readonly screen: LiveScreen;

	constructor(options: Omit<ScreenOptions, "render">) {
		this.screen = new LiveScreen({ ...options, render: (options) => renderLive(this.state, options) });
	}

	/** What is printed during the call stays, above the live part */
	above: LiveScreen["above"] = (print, endsLine) => this.screen.above(print, endsLine);

	stop(): void {
		this.screen.stop();
	}

	fileQueued({ id, relativeModuleId }: TestModule): void {
		this.state.fileQueued(id, relativeModuleId);
	}

	fileLoaded({ id, children }: TestModule): void {
		this.state.fileLoaded(id);
		for (const test of children.allTests()) if (!isLeftOut(test)) this.state.testCollected(test.id);
	}

	/** Also when its process has ended early */
	fileEnded(module: TestModule): void {
		this.state.fileLoaded(module.id);
		this.state.hookEnded(module.id);
		for (const suite of module.children.allSuites()) this.state.hookEnded(suite.id);
		for (const test of module.children.allTests()) this.state.testEnded(test.id);
	}

	/** Start and stop of a scenario */
	hookStarted({ name, entity }: ReportedHookContext): void {
		const action = ACTIONS.get(name);
		if (!action || entity.type === "test" || !entity.meta().testurio) return;
		const title = entity.type === "module" ? entity.relativeModuleId : entity.fullName;
		this.state.hookStarted(entity.id, { title, action }, Date.now());
	}

	hookEnded({ entity }: ReportedHookContext): void {
		this.state.hookEnded(entity.id);
	}

	testStarted({ id, fullName, module, project, options }: TestCase): void {
		const named = { title: fullName, file: module.relativeModuleId, project: project.name };
		this.state.testStarted(id, { ...named, repeats: Boolean(options.repeats) }, Date.now());
	}

	stepsChanged({ id }: TestCase, { attempt, steps }: StepArtifact): void {
		this.state.stepsChanged(id, attempt, steps);
	}

	testEnded(test: TestCase): void {
		const { state } = test.result();
		// With `bail` Vitest tells also the end of tests that it has not run
		this.state.testEnded(test.id, state === "pending" ? undefined : state);
	}
}

/** By `skip`, `todo`, `only` or a filter */
function isLeftOut({ options: { mode } }: TestCase): boolean {
	return mode === "skip" || mode === "todo";
}
