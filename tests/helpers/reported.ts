/**
 * What the reporters of tests/fixtures/vitest/reports/reporter.ts have recorded.
 */

import { OWN_REPORTER, type RunOptions, runVitest, type VitestRun } from "./run-vitest";

/** Only the fields of the event are there */
export interface ReportedEvent {
	event: string;
	id: string;
	name: string;
	status?: string;
	description?: string;
	metadata?: Record<string, unknown>;
	/** The payloads as inspect() of Node prints them */
	seen?: string;
	file?: string;
	message?: string;
	error?: string;
	steps: string[];
	failure?: { label: string; step?: number; isError: boolean };
	passed?: boolean;
	passedTests?: number;
	failedTests?: number;
	warnings?: number;
	scenario?: { id: string; name: string };
	test: string;
	artifacts: string[];
	/** Results with payloads that Vitest still has when the reporters have them */
	kept: number;
}

export interface ReportedRun extends VitestRun {
	reported: ReportedEvent[];
	/** The events with this name */
	of(event: string): ReportedEvent[];
	/** Events of one scenario, without those of steps */
	story(scenario: string): string[];
}

export async function runReported(args: string[], options: RunOptions = {}): Promise<ReportedRun> {
	const run = await runVitest(args, { reporter: OWN_REPORTER, ...options });
	const reported = run.events.flatMap((line): ReportedEvent[] => {
		const [, event, data] = /^(on\w+|artifacts) (\{.*\})$/s.exec(line) ?? [];
		return event ? [{ event, ...JSON.parse(data) }] : [];
	});
	const story = (scenario: string) => {
		const id = reported.find(({ event, name }) => event === "onStart" && name === scenario)?.id;
		return reported
			.filter((one) => !one.event.startsWith("onStep") && (one.id === id || one.scenario?.id === id))
			.map(({ event, name, status, message }) => [event, name, status, message].filter(Boolean).join(" "));
	};
	return { ...run, reported, of: (name) => reported.filter(({ event }) => event === name), story };
}
