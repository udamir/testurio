/** Errors of ordinary tests with several lines, or without a text */

import { it } from "vitest";

const throws = (error: unknown) => () => {
	throw error;
};

it("two lines", throws(new Error("first\r\nsecond → third")));
it("empty lines", throws(new Error("\n\n  first\nsecond")));
it("colours", throws(new Error("\u001b[1mfirst\u001b[22m\nsecond")));
it("colours in one line", throws(new Error("\u001b[1mfirst\u001b[22m")));
it("no text", throws(new Error("")));
it("no error", throws({ code: 1 }));
