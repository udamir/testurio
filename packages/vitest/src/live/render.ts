/**
 * The lines of the live part. A function of the state: it knows neither Vitest nor a terminal.
 */

import { styleText } from "node:util";
import cliTruncate from "cli-truncate";
import { oneLine } from "../one-line";
import { cutName, type Named, namesOf } from "./names";
import type { LiveState, Progress, RunningHook, RunningTest, StepLine } from "./state";
import { STEP_SIGNS, type Style } from "./step-line";
import { hasRoom } from "./view";

export interface RenderOptions {
	rows: number;
	columns: number;
	now: number;
	/** Number of the drawing: it turns the sign of the running ones */
	frame: number;
	color: boolean;
}

const FRAMES = [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"];

/** Steps of one test case */
const MAX_STEPS = 5;

/** Columns that a name has beside its state. With less only the state is shown */
const MIN_NAME = 8;

/**
 * At most `rows - 2` lines, because an empty line stands before them and the cursor below. No line is wider than
 * `columns - 1`.
 */
export function renderLive(state: LiveState, options: RenderOptions): string[] {
	const { rows, columns } = options;
	const running = [...state.tests.values(), ...state.hooks.values()].sort((one, two) => one.since - two.since);
	const names = namesOf(running);
	const page = new Page(options, names);
	const progress = page.progress(state.progress);
	if (!hasRoom({ rows, columns })) {
		const count = running.length || state.files.size;
		if (count === 0) return progress;
		return [page.count(`${count} ${running.length ? "running" : "loading"}`, state.progress, running[0]?.since)];
	}
	const height = rows - 2 - progress.length;
	if (running.length > 0) {
		const entry = (index: number) => entryOf(running[index], names[index], page);
		return [...firstOf(running.length, entry, height, page), ...progress];
	}
	const files = [...state.files.values()];
	const entry = (index: number) => ({ lines: [page.head(oneLine(files[index].title), files[index])] });
	return [...firstOf(files.length, entry, height, page), ...progress];
}

interface Entry {
	lines: string[];
	/** For the first entry when it does not fit: the name and the current step */
	short?: string[];
}

function entryOf(one: RunningTest | RunningHook, name: string, page: Page): Entry {
	if (!("steps" in one)) return { lines: [page.head(name, one, `  ${one.action}`, one.since)] };
	const { since, steps } = one;
	const head = page.head(name, one, triesOf(one), since);
	return { lines: [head, ...stepLines(steps, MAX_STEPS, page)], short: [head, ...stepLines(steps, 1, page)] };
}

/** The first entries that fit as a whole, and the number of the others. Only what may be shown is made. */
function firstOf(count: number, entry: (index: number) => Entry, height: number, page: Page): string[] {
	const entries: Entry[] = [];
	let total = 0;
	while (entries.length < count && total <= height)
		total += entries[entries.push(entry(entries.length)) - 1].lines.length;
	if (total <= height) return entries.flatMap(({ lines }) => lines);
	const room = count > 1 ? height - 1 : height;
	const [{ lines, short = lines }, ...others] = entries;
	const shown = lines.length <= room ? [...lines] : short.slice(0, room);
	let left = count - 1;
	for (const { lines } of others) {
		if (shown.length + lines.length > room) break;
		shown.push(...lines);
		left--;
	}
	return left > 0 ? [...shown, page.line(`+${left} more`)] : shown;
}

function triesOf({ attempt, repeats }: RunningTest): string {
	return attempt > 1 ? ` (${repeats ? "repeat" : "retry"} x${attempt - 1})` : "";
}

/** The current step and those before it, with the number of the steps that are left out */
function stepLines(steps: RunningTest["steps"], limit: number, page: Page): string[] {
	const all = [...steps].sort(([one], [two]) => one - two);
	const current = all.filter(([, { status }]) => status === "running").slice(-limit);
	const free = limit - current.length;
	const ended = free > 0 ? all.filter(([, { status }]) => status !== "running").slice(-free) : [];
	const shown = [...ended, ...current].sort(([one], [two]) => one - two);
	const left = all.length - shown.length;
	const lines = shown.map(([number, step]) => page.step(number, step));
	return left > 0 && limit > 1 ? [page.line(`    … ${left} ${left === 1 ? "step" : "steps"}`), ...lines] : lines;
}

class Page {
	private readonly width: number;

	constructor(
		readonly options: RenderOptions,
		/** Of all that run */
		private readonly names: readonly string[]
	) {
		this.width = options.columns - 1;
	}

	/** One that runs: its project and name, what stands behind it, and its time. A long name is cut at its front */
	head(name: string, { project }: Pick<Named, "project">, state = "", since?: number): string {
		const { frame, now } = this.options;
		const time = since === undefined ? "" : `  ${seconds(now - since)}`;
		const room = this.width - 3 - time.length;
		// In the form that Vitest has without colours
		const label = project ? `${cliTruncate(`|${oneLine(project)}|`, Math.floor(room / 3))} ` : "";
		const free = room - label.length - state.length;
		const text =
			free < MIN_NAME && state ? cliTruncate(state.trim(), room) : `${label}${cutName(name, free, this.names)}${state}`;
		return cliTruncate(
			` ${this.style("cyan", FRAMES[frame % FRAMES.length])} ${text}${this.style("dim", time)}`,
			this.width
		);
	}

	/** How many run or load, and how many are done when there is room for both */
	count(text: string, progress: Progress, since?: number): string {
		const done = doneOf(progress);
		const line = this.head("", {}, `${text}, ${done}`, since);
		return progress.total > 0 && line.includes(done) ? line : this.head("", {}, text, since);
	}

	/** The last line. None before the first test is collected */
	progress(progress: Progress): string[] {
		const { total, failed } = progress;
		if (total === 0) return [];
		const done = ` ${doneOf(progress)}`;
		if (failed === 0) return [this.style("dim", done)];
		return [cliTruncate(this.style("dim", `${done}, `) + this.style("red", `${failed} failed`), this.width)];
	}

	step(number: number, { text, status, since, duration }: StepLine): string {
		const { sign, style } = STEP_SIGNS[status];
		const isRunning = status === "running";
		const time = isRunning ? seconds(this.options.now - since) : milliseconds(duration ?? 0);
		const start = `${sign} ${number} `;
		const label = cliTruncate(oneLine(text), this.width - 5 - start.length - 2 - time.length);
		const line = isRunning ? this.style(style, `${start}${label}`) : `${this.style(style, sign)} ${number} ${label}`;
		return `     ${line}  ${this.style("dim", time)}`;
	}

	/** Below or beside the entries */
	line(text: string): string {
		return this.style("dim", cliTruncate(` ${text}`, this.width));
	}

	private style(style: Style, text: string): string {
		return this.options.color && text ? styleText(style, text, { validateStream: false }) : text;
	}
}

function doneOf({ done, total }: Progress): string {
	return `${done} of ${total} done`;
}

/** 3.1s. Never below 0: the clock of the computer may change */
function seconds(time: number): string {
	return `${(Math.max(0, time) / 1000).toFixed(1)}s`;
}

function milliseconds(time: number): string {
	return time < 1000 ? `${Math.round(time)}ms` : seconds(time);
}
