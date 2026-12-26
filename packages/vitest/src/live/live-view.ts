/**
 * Shows what runs, from the events of Vitest.
 */

import type { ReportedHookContext, TestCase, TestModule, TestSuite } from "vitest/node";
import type { StepArtifact } from "../messages";
import type { Named } from "./names";
import { type RenderOptions, renderLive } from "./render";
import { LiveScreen, type ScreenOptions } from "./screen";
import { LiveState } from "./state";

const ACTIONS = new Map([
	["beforeAll", "starting components"],
	["afterAll", "stopping components"],
]);

export interface LiveViewOptions extends Omit<ScreenOptions, "render"> {
	/** Vitest runs more than one project */
	hasProjects: boolean;
}

/** For one run of Vitest */
export class LiveView {
	private readonly state = new LiveState();
	private readonly screen: LiveScreen;
	/** Files with a scenario that run, and the ids of their processes */
	private readonly processes = new Map<TestModule, number>();

	constructor(private readonly options: LiveViewOptions) {
		this.screen = new LiveScreen({ ...options, render: (options) => this.render(options) });
	}

	stop(): void {
		this.screen.stop();
	}

	fileQueued(module: TestModule): void {
		this.state.fileQueued(module.id, this.named(module));
	}

	fileLoaded(module: TestModule): void {
		this.state.fileLoaded(module.id);
		for (const test of module.children.allTests()) if (!isLeftOut(test)) this.state.testCollected(test.id);
		const pid = processOf(module);
		if (pid) this.processes.set(module, pid);
	}

	/** Also when its process has ended early */
	fileEnded(module: TestModule): void {
		this.processes.delete(module);
		this.state.fileLoaded(module.id);
		this.state.hookEnded(module.id);
		for (const suite of module.children.allSuites()) this.state.hookEnded(suite.id);
		for (const test of module.children.allTests()) this.state.testEnded(test.id);
	}

	/** Start and stop of a scenario */
	hookStarted({ name, entity }: ReportedHookContext): void {
		const action = ACTIONS.get(name);
		if (!action || entity.type === "test" || !entity.meta().testurio) return;
		this.state.hookStarted(entity.id, { ...this.named(entity), action }, Date.now());
	}

	hookEnded({ entity }: ReportedHookContext): void {
		this.state.hookEnded(entity.id);
	}

	testStarted(test: TestCase): void {
		const file = test.module.relativeModuleId;
		const repeats = Boolean(test.options.repeats);
		this.state.testStarted(test.id, { ...this.named(test), file, repeats }, Date.now());
	}

	stepsChanged({ id }: TestCase, { attempt, steps }: StepArtifact): void {
		this.state.stepsChanged(id, attempt, steps);
	}

	testEnded(test: TestCase): void {
		const { state } = test.result();
		// With `bail` Vitest tells also the end of tests that it has not run
		this.state.testEnded(test.id, state === "pending" ? undefined : state);
	}

	private render(options: RenderOptions): string[] {
		// Vitest tells it only at the end of the run
		for (const [module, pid] of this.processes) if (!isAlive(pid)) this.fileEnded(module);
		return renderLive(this.state, options);
	}

	private named(entity: TestCase | TestSuite | TestModule): Named {
		const title = entity.type === "module" ? entity.relativeModuleId : entity.fullName;
		return { title, project: this.options.hasProjects ? entity.project.name : undefined };
	}
}

/** By `skip`, `todo`, `only` or a filter */
function isLeftOut({ options: { mode } }: TestCase): boolean {
	return mode === "skip" || mode === "todo";
}

function processOf(module: TestModule): number | undefined {
	for (const home of [module, ...module.children.allSuites()]) {
		const { pid } = home.meta().testurio ?? {};
		if (pid) return pid;
	}
	return undefined;
}

function isAlive(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch (error) {
		// Any other error tells that there is one
		return !(error instanceof Error && "code" in error && error.code === "ESRCH");
	}
}
