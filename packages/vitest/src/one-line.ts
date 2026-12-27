/**
 * Texts of the user in one line of the terminal.
 */

import { stripVTControlCharacters } from "node:util";
import { redactText } from "testurio/internal";

/** No code of a terminal, no line break, no sign that turns the direction of the text and no secret passes */
export function oneLine(text: string): string {
	const plain = stripVTControlCharacters(text).replaceAll(/\p{Bidi_Control}/gu, "");
	return redactText(plain.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " "));
}
