/**
 * Names of what runs. Equal ones get their file and their project, so that they can be told apart.
 */

import { stripVTControlCharacters } from "node:util";
import cliTruncate from "cli-truncate";
import { redactText } from "testurio/internal";

export interface Named {
	/** "Orders > Pay an order" */
	title: string;
	/** Missing when a scenario starts or stops */
	file?: string;
	/** Name of the project of Vitest. Empty: it has none */
	project?: string;
}

/** The names of all that run, in the same order */
export function namesOf(running: readonly Named[]): string[] {
	const names = running.map(({ title }) => oneLine(title));
	extendEqual(names, (index) => running[index].file, " > ");
	// In the form that Vitest has without colours
	extendEqual(names, (index) => running[index].project && `|${running[index].project}|`, " ");
	return names;
}

/** Sets the text of each one before its name when another one has the same name */
function extendEqual(names: string[], textOf: (index: number) => string | undefined, sign: string): void {
	const counts = new Map<string, number>();
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	names.forEach((name, index) => {
		const text = textOf(index);
		if (text && (counts.get(name) ?? 0) > 1) names[index] = `${oneLine(text)}${sign}${name}`;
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

/** Names come from the user: no code of a terminal, no line break and no secret passes */
export function oneLine(text: string): string {
	return redactText(stripVTControlCharacters(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " "));
}
