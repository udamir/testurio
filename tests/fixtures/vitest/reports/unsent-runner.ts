/** Nothing of testurio reaches the main process, or with NO_PAYLOADS only what has no payloads: they are too big */

import { type RunnerTestCase, type SerializedConfig, type TestArtifact, TestRunner } from "vitest";

type Send = (test: RunnerTestCase, artifact: TestArtifact) => Promise<TestArtifact>;

const isSmall = (artifact: TestArtifact) =>
	artifact.type !== "testurio:result" || artifact.result.steps.every(({ metadata }) => metadata === undefined);

export default class extends TestRunner {
	constructor(config: SerializedConfig) {
		super(config);
		let send: Send | undefined;
		// Vitest sends before it calls a method with this name, and puts its own function here after the constructor
		Object.defineProperty(this, "onTestArtifactRecord", {
			get: () => send,
			set: (original: Send) => {
				send = async (test, artifact) => {
					if (!process.env.NO_PAYLOADS || !isSmall(artifact)) throw new Error("too big");
					return original(test, artifact);
				};
			},
		});
	}
}
