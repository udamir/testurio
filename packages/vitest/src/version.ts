/** Which Vitest this package works with */

import { vitestError } from "./errors";

/** Fails for a Vitest that is too old or too new */
export function checkVersion(found: string): void {
	const [major, minor, patch] = found.split(/[.-]/).map(Number);
	if (major !== 5 || minor < 1 || (minor === 1 && patch < 1)) throw vitestError("ERR_VITEST_VERSION", { found });
}
