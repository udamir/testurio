/** Without testurio, so that a config can use it too: that is not loaded with the aliases */

import { appendFileSync } from "node:fs";

/** The tests read these lines with run-vitest.ts */
export function record(event: string): void {
	if (process.env.RECORD) appendFileSync(process.env.RECORD, `${JSON.stringify({ event, pid: process.pid })}\n`);
}
