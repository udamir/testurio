/** The file with failed tests is the first one. By itself Vitest orders the files by the results of earlier runs. */

import { defineConfig, mergeConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import base from "../vitest.config";

const isLater = ({ moduleId }: TestSpecification) => Number(!moduleId.includes("red-runs"));

class RedFirst extends BaseSequencer {
	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		return files.toSorted((one, two) => isLater(one) - isLater(two));
	}
}

export default mergeConfig(base, defineConfig({ test: { sequence: { sequencer: RedFirst } } }));
