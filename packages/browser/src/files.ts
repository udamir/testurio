/**
 * Pictures and traces of failed test cases.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ResultAttachment } from "testurio";
import { withLimit } from "testurio/internal";
import type { Session } from "./session.js";
import type { BrowserOptions } from "./types.js";

const DEFAULT_FOLDER = ".testurio/browser";
/** Only files with a name of testurio are ever removed */
const FILE_NAME = /^testurio-[\w-]*-[0-9a-f]{8}\.(?:png|zip)$/;
const DAY = 86_400_000;
/** Shorter than the time that the core gives, so that a page that hangs leaves time for the trace */
const PICTURE_LIMIT = 1500;

/** Those that this process has cleaned */
const prepared = new Set<string>();

function prepareFolder(outputDir: string | undefined): string {
	const folder = path.resolve(outputDir ?? DEFAULT_FOLDER);
	mkdirSync(folder, { recursive: true });
	if (prepared.has(folder)) return folder;
	prepared.add(folder);
	const ignore = path.join(folder, ".gitignore");
	if (outputDir === undefined && !existsSync(ignore)) writeFileSync(ignore, "*\n");
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		if (!entry.isFile() || !FILE_NAME.test(entry.name)) continue;
		const file = path.join(folder, entry.name);
		// Another process may have removed it
		const { mtimeMs = Date.now() } = statSync(file, { throwIfNoEntry: false }) ?? {};
		if (Date.now() - mtimeMs > DAY) rmSync(file, { force: true });
	}
	return folder;
}

export interface MadeFiles {
	files: ResultAttachment[];
	/** Why another one is missing */
	errors: unknown[];
}

/** The page as it is now, and what has happened until now */
export async function makeFiles(
	{ page, context, name }: Session,
	{ outputDir, trace, withoutScreenshots }: BrowserOptions
): Promise<MadeFiles> {
	if (withoutScreenshots && !trace) return { files: [], errors: [] };
	const folder = prepareFolder(outputDir);
	const title = name.replace(/\W+/g, "-").slice(0, 60);
	const fileOf = (ending: string) => path.join(folder, `testurio-${title}-${randomUUID().slice(0, 8)}.${ending}`);

	const picture = async (): Promise<ResultAttachment> => {
		const file = fileOf("png");
		// While a trace is recorded, Playwright takes seconds longer than its own limit when the page hangs
		const work = page.screenshot({ path: file, timeout: PICTURE_LIMIT });
		await withLimit(work, PICTURE_LIMIT, () => new Error(`no picture of the page within ${PICTURE_LIMIT} ms`));
		return { name: "Screenshot", contentType: "image/png", path: file };
	};
	const traceFile = async (): Promise<ResultAttachment> => {
		const file = fileOf("zip");
		await context.tracing.stop({ path: file });
		return { name: "Trace", contentType: "application/vnd.allure.playwright-trace", path: file };
	};
	const outcomes: PromiseSettledResult<ResultAttachment>[] = [];
	// One after the other: the trace holds the way to the picture
	for (const make of [...(withoutScreenshots ? [] : [picture]), ...(trace ? [traceFile] : [])]) {
		outcomes.push(...(await Promise.allSettled([make()])));
	}
	return {
		files: outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : [])),
		errors: outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : [])),
	};
}
