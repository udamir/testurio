/**
 * The lines of the live part. A function of the state: it knows neither Vitest nor a terminal.
 */

import { stripVTControlCharacters, styleText } from "node:util";
import cliTruncate from "cli-truncate";
import { redactText } from "testurio/internal";
import type { LiveState, RunningHook, RunningTest, StepLine } from "./state";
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
	const page = new Page(options);
	const running = [...state.tests.values(), ...state.hooks.values()].sort((one, two) => one.since - two.since);
	if (!hasRoom({ rows, columns })) {
		const count = running.length || state.files.size;
		if (count === 0) return [];
		return [page.head("", `${count} ${running.length ? "running" : "loading"}`, running[0]?.since)];
	}
	if (running.length === 0) {
		const names = [...state.files.values()];
		return firstOf(names.length, (index) => ({ lines: [page.head(names[index])] }), rows - 2, page);
	}
	return firstOf(running.length, (index) => entryOf(running[index], page), rows - 2, page);
}

interface Entry {
	lines: string[];
	/** For the first entry when it does not fit: the name and the current step */
	short?: string[];
}

function entryOf(one: RunningTest | RunningHook, page: Page): Entry {
	if (!("steps" in one)) return { lines: [page.head(one.title, `  ${one.action}`, one.since)] };
	const { title, since, steps } = one;
	const head = page.head(title, triesOf(one), since);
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
	const shown = lines.length <= room ? [...lines] : short;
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

	constructor(readonly options: RenderOptions) {
		this.width = options.columns - 1;
	}

	/** One that runs: its name, what stands behind it, and its time. A long name is cut at its front */
	head(name: string, state = "", since?: number): string {
		const { frame, now } = this.options;
		const time = since === undefined ? "" : `  ${seconds(now - since)}`;
		const room = this.width - 3 - time.length;
		const free = room - state.length;
		const text =
			free < MIN_NAME && state
				? cliTruncate(state.trim(), room)
				: `${cliTruncate(oneLine(name), free, { position: "start" })}${state}`;
		return cliTruncate(
			` ${this.style("cyan", FRAMES[frame % FRAMES.length])} ${text}${this.style("dim", time)}`,
			this.width
		);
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

/** Names come from the user: no code of a terminal, no line break and no secret passes */
function oneLine(text: string): string {
	return redactText(stripVTControlCharacters(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " "));
}

/** 3.1s. Never below 0: the clock of the computer may change */
function seconds(time: number): string {
	return `${(Math.max(0, time) / 1000).toFixed(1)}s`;
}

function milliseconds(time: number): string {
	return time < 1000 ? `${Math.round(time)}ms` : seconds(time);
}
