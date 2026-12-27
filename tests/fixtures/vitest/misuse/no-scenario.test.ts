import { scenarioTests } from "@testurio/vitest";
import { logIn } from "../cases";

// @ts-expect-error - the scenario is missing
scenarioTests([logIn]);
