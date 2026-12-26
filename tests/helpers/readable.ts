/** A text, and what somebody reads from the hex in it, also when a digit is missing at one end */
export function readable(text: string): string {
	const decode = (digits: string) => Buffer.from(digits, "hex").toString("latin1");
	const runs = text.match(/[0-9a-f]{6,}/g) ?? [];
	return [text, ...runs.flatMap((run) => [decode(run), decode(run.slice(1))])].join("\n");
}
