/**
 * How a step looks, in the live view and below a failed test.
 */

import type { styleText } from "node:util";
import type { TestStepResult } from "testurio";

export type StepStatus = NonNullable<TestStepResult["status"]>;
export type Style = Parameters<typeof styleText>[0];

interface Sign {
	sign: string;
	style: Style;
}

export const STEP_SIGNS: Record<StepStatus | "running", Sign> = {
	running: { sign: "→", style: "cyan" },
	passed: { sign: "✓", style: "green" },
	failed: { sign: "✗", style: "red" },
	broken: { sign: "!", style: "yellow" },
	skipped: { sign: "↓", style: "dim" },
};

type NamedStep = Pick<TestStepResult, "type" | "description" | "messageType" | "componentName">;

/** The description, or what the step does: waitEvent "pong" on "client" */
export function stepText({ type, description, messageType, componentName }: NamedStep): string {
	if (description && description !== type) return description;
	return `${type}${messageType ? ` "${messageType}"` : ""}${componentName ? ` on "${componentName}"` : ""}`;
}
