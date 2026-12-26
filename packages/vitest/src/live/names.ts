/**
 * Names of what runs. Equal ones of a project get their file, so that they can be told apart.
 */

import cliTruncate from "cli-truncate";
import { oneLine } from "../one-line";

export interface Named {
	/** "Orders > Pay an order" */
	title: string;
	/** Missing when a scenario starts or stops */
	file?: string;
	/** Name of the project of Vitest. Missing when there is only one */
	project?: string;
}

/** The names of all that run, in the same order */
export function namesOf(running: readonly Named[]): string[] {
	const names = running.map(({ title }) => oneLine(title));
	const keys = running.map(({ project }, index) => JSON.stringify([project, names[index]]));
	const counts = new Map<string, number>();
	for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
	return names.map((name, index) => {
		const { file } = running[index];
		return file && counts.get(keys[index]) !== 1 ? `${oneLine(file)} > ${name}` : name;
	});
}

/**
 * Cuts a name at its front, because its end tells the most. When one of the others ends in the same way, the name
 * starts where the two begin to differ, and is cut in its middle.
 */
export function cutName(name: string, columns: number, others: readonly string[] = []): string {
	const cut = cliTruncate(name, columns, { position: "start" });
	if (cut === name) return name;
	const end = cut.slice(1);
	const alike = others.filter((other) => other !== name && other.endsWith(end));
	if (alike.length === 0) return cut;
	const same = Math.max(...alike.map((other) => sameStart(name, other)));
	// The other one goes on after this one has ended
	if (same === name.length) return cutMiddle(name, 0, columns);
	const [difference] = name.slice(same);
	const word = Math.max(name.lastIndexOf(" ", same - 1), name.lastIndexOf("/", same - 1)) + 1;
	const fromWord = cutMiddle(name, word, columns);
	// The word may be too long to show the difference
	return fromWord.includes(name.slice(word, same) + difference) ? fromWord : cutMiddle(name, same, columns);
}

function cutMiddle(name: string, from: number, columns: number): string {
	return cliTruncate(`${from > 0 ? "…" : ""}${name.slice(from)}`, columns, { position: "middle" });
}

/** Number of the characters at the start that are the same */
function sameStart(one: string, two: string): number {
	let index = 0;
	while (index < one.length && one.codePointAt(index) === two.codePointAt(index)) index++;
	return index;
}
