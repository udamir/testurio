/**
 * A component on BaseComponent that is told what has ended, and attaches files.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ResultAttachment, TestWarning } from "testurio";
import { Probe, type ProbeOptions } from "./probe-component";

type Files = readonly ResultAttachment[] | Promise<readonly ResultAttachment[]>;

export interface BoxOptions extends ProbeOptions {
	onTestCaseFailed?: () => Files;
	onStepsEnded?: () => Files;
	/** The files of stepsEnded() after init() */
	onInitEnded?: () => Files;
	onCloseInit?: () => unknown;
}

type Warnings = readonly TestWarning[];

/** Its warnings at the end of init() and of stop() */
export interface PhaseOptions extends BoxOptions {
	atInitEnd?: () => Warnings;
	atCloseInit?: () => Warnings;
	atStopEnd?: () => Warnings | Promise<Warnings>;
}

/** Its log gets the name of each of these calls, among the names of the actions. Its kind is "Box". */
export class Box extends Probe {
	constructor(
		name = "box",
		private readonly box: BoxOptions = {}
	) {
		super(name, box);
	}

	async testCaseFailed(_testCaseId: string): Promise<readonly ResultAttachment[]> {
		this.log.push("testCaseFailed");
		return (await this.box.onTestCaseFailed?.()) ?? [];
	}

	async stepsEnded(_testCaseId: string, failed: boolean): Promise<readonly ResultAttachment[]> {
		this.log.push(`stepsEnded failed=${failed}`);
		return (await this.box.onStepsEnded?.()) ?? [];
	}

	async initEnded({ failed }: { failed: boolean }): Promise<{ attachments: readonly ResultAttachment[] }> {
		this.log.push(`initEnded failed=${failed}`);
		return { attachments: (await this.box.onInitEnded?.()) ?? [] };
	}

	async closeInit(_limit: AbortSignal): Promise<void> {
		this.log.push("closeInit");
		await this.box.onCloseInit?.();
	}
}

/** A box that finds something at the end of init() and of stop() */
export class WarningBox extends Probe {
	constructor(
		name = "box",
		private readonly phases: PhaseOptions = {}
	) {
		super(name, phases);
	}

	async initEnded(): Promise<{ attachments: readonly ResultAttachment[]; warnings?: Warnings }> {
		return { attachments: [], warnings: this.phases.atInitEnd?.() };
	}

	async closeInit(): Promise<{ warnings?: Warnings }> {
		return { warnings: this.phases.atCloseInit?.() };
	}

	async stopEnded(): Promise<{ warnings?: Warnings }> {
		this.log.push("stopEnded");
		return { warnings: await this.phases.atStopEnd?.() };
	}
}

export const TEXT = Buffer.from("the log of the run\n");
/** The signature of a PNG */
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** An empty ZIP archive */
export const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);

/** Writes a file and returns how a component attaches it */
export function writeAttachment(
	folder: string,
	fileName: string,
	{ name, contentType, content }: { name: string; contentType: string; content: Buffer }
): ResultAttachment {
	mkdirSync(folder, { recursive: true });
	const file = path.join(folder, fileName);
	writeFileSync(file, content);
	return { name, contentType, path: file };
}

export const textFile = (folder: string, fileName = "run.txt") =>
	writeAttachment(folder, fileName, { name: "Log", contentType: "text/plain", content: TEXT });

export const pngFile = (folder: string, fileName = "screen.png") =>
	writeAttachment(folder, fileName, { name: "Screenshot", contentType: "image/png", content: PNG });

export const zipFile = (folder: string, fileName = "trace.zip") =>
	writeAttachment(folder, fileName, { name: "Trace", contentType: "application/zip", content: ZIP });
