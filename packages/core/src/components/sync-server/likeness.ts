/** Length of the text that both have at their start, and then at their end */
function likeness(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	let start = 0;
	while (start < limit && a[start] === b[start]) start++;
	let end = 0;
	while (end < limit - start && a.at(-1 - end) === b.at(-1 - end)) end++;
	return start + end - Math.abs(a.length - b.length) / 2;
}

/** The names that are most like `name` first, for messages about a wrong name */
export function byLikeness(name: string, known: readonly string[]): string[] {
	const wanted = name.toLowerCase();
	return known
		.map((candidate) => ({ candidate, score: likeness(wanted, candidate.toLowerCase()) }))
		.sort((a, b) => b.score - a.score)
		.map(({ candidate }) => candidate);
}
