/** Text of an error without the lines that tell where in the test it happened */
export function withoutPlace(text: string | undefined): string | undefined {
	return text?.replaceAll(/\n {2}At: .*/g, "");
}
