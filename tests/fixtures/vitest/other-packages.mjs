/** For --import: the package of the variable MISSING is not installed, or Vitest has the version of OLD_VITEST */

import { registerHooks } from "node:module";

const { MISSING, OLD_VITEST } = process.env;

registerHooks({
	resolve(name, context, next) {
		if (OLD_VITEST && name === "vitest/node") {
			return { url: `data:text/javascript,export const version = "${OLD_VITEST}"`, shortCircuit: true };
		}
		if (name !== MISSING && !name.startsWith(`${MISSING}/`)) return next(name, context);
		const error = new Error(`Cannot find package '${MISSING}' imported from ${context.parentURL}`);
		throw Object.assign(error, { code: "ERR_MODULE_NOT_FOUND" });
	},
});
