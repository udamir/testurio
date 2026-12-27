import { scenarioTest } from "@testurio/vitest";

// @ts-expect-error - a name is not a component
scenarioTest({ components: ["api"] });
