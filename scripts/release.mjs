/**
 * Sets the version of a release in all packages of the workspace.
 *
 *   pnpm release 0.9.0 --dry-run    prints the changes
 *   pnpm release 0.9.0              writes them
 *
 * It only edits files: it does not commit, tag, push or publish. The peer range of the packages on
 * testurio is `workspace:^`, which pnpm replaces with `^<version>` when it packs them.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const README = "README.md";
const CORE_README = "packages/core/README.md";

function fail(message) {
	console.error(message);
	process.exit(1);
}

function readArguments() {
	try {
		const { values, positionals } = parseArgs({
			allowPositionals: true,
			options: { "dry-run": { type: "boolean", default: false } },
		});
		return { dryRun: values["dry-run"], versions: positionals };
	} catch (error) {
		return fail(error.message);
	}
}

const { dryRun, versions } = readArguments();
const [version] = versions;
// Words like "minor" would give another version in every run
if (versions.length !== 1 || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)) {
	fail("Usage: pnpm release <version> [--dry-run], for example: pnpm release 0.9.0 --dry-run");
}

const { status, error } = spawnSync(
	"pnpm",
	["version", version, "--recursive", "--allow-same-version", "--no-git-checks", ...(dryRun ? ["--dry-run"] : [])],
	{ stdio: "inherit" }
);
if (status !== 0) fail(`pnpm version failed${error ? `: ${error.message}` : ""}`);

// The page of testurio on npm shows the README of the repository
if (!readFileSync(README).equals(readFileSync(CORE_README))) {
	console.log(`${CORE_README}: copy of ${README}`);
	if (!dryRun) copyFileSync(README, CORE_README);
}

if (dryRun) {
	console.log("\nDry run: nothing was changed.");
} else {
	console.log(`
Next steps, by hand:
  1. CHANGELOG.md has an entry for ${version}
  2. pnpm build && pnpm lint && pnpm typecheck && pnpm test:run
  3. commit, open a pull request and merge it
  4. pnpm publish:all --dry-run, then pnpm publish:all
  5. tag ${version}`);
}
