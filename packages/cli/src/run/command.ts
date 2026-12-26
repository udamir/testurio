/**
 * `testurio run`. Everything about Vitest is in `@testurio/vitest/run`, which is loaded only for this command.
 */

import { Command } from "commander";
import { loadRunConfig } from "../config/loader.js";
import type { RunConfig, RunFlagValues } from "../config/run-schema.js";
import { errorText, runError } from "../errors.js";

interface RunCommandOptions extends RunFlagValues {
	config?: string;
	envFile?: string[];
}

const PACKAGES = ["@testurio/vitest", "vitest"];

const collect = (value: string, values: string[] = []): string[] => [...values, value];

export class RunCommand extends Command {
	/** What stands behind `--`. commander puts it to the files. */
	private vitestArguments: string[] = [];

	/** @param execute - Prints an error of the function, sets the exit code and ends the process if it has to */
	constructor(parent: Command, execute: (run: () => Promise<{ mustExit: boolean }>) => Promise<void>) {
		super("run");
		this.copyInheritedSettings(parent).configureOutput({
			outputError: (text, write) => {
				write(text);
				if (!text.includes("unknown option")) return;
				write("  Options of Vitest stand behind --, for example: testurio run -- --pool threads\n");
			},
		});
		this.description("Run test files with Vitest")
			.argument("[files...]", "Parts of file names, as in Vitest")
			.usage("[options] [files...] [-- options of Vitest]")
			.option("-t, --test-name-pattern <pattern>", 'Only tests whose full name matches, "Users > Get user"')
			.option("--parallel", "Run files at the same time")
			.option("--no-parallel", "Run files one after another (default)")
			.option("--max-workers <n>", "At most n files at the same time, number or percent")
			.option("--timeout <ms>", "Limit for one test case, 0: none")
			.option("--retry <n>", "Repeat a failed test case up to n times")
			.option("--bail <n>", "Stop after n failed tests")
			.option("--shard <i/n>", "Run one part of the files")
			.option("--watch", "Run again when a file changes")
			.option("--coverage", "Collect coverage")
			.option("--reporter <name>", "Further reporters of Vitest: junit, json, html, blob, github-actions", collect)
			.option("--output-file <path>", "File for junit, json or blob")
			.option("--fail-on-warnings", "Warnings fail the test")
			.option("--pass-with-no-tests", "No test is not an error")
			.option("--verbose", "Print the steps of all tests and the contents of messages")
			.option("--view <view>", "Show the running tests in a terminal: auto (not in CI), live, plain (never)")
			.option("--env-file <path>", "Read environment variables, can be repeated", collect)
			.option("-c, --config <path>", "Path of testurio.config.ts")
			.action((files: string[], options: RunCommandOptions) =>
				execute(() => run(files, options, this.vitestArguments))
			);
	}

	override parseOptions(argv: string[]): ReturnType<Command["parseOptions"]> {
		const end = argv.indexOf("--");
		if (end < 0) return super.parseOptions(argv);
		this.vitestArguments = argv.slice(end + 1);
		return super.parseOptions(argv.slice(0, end));
	}
}

async function run(
	files: string[],
	options: RunCommandOptions,
	vitestArguments: string[]
): Promise<{ mustExit: boolean }> {
	const { config: configPath, envFile = [], ...values } = options;
	readEnvFiles(envFile);
	const config: RunConfig = (await loadRunConfig(configPath)) ?? {};
	const { checkFlags } = await import("../config/run-schema.js");
	const flags = checkFlags(values, config);
	const { runTests } = await loadRunner();
	try {
		const { exitCode, mustExit } = await runTests({ files, flags, config, vitestArguments });
		process.exitCode = exitCode;
		return { mustExit };
	} catch (error) {
		throw runError(withPlaces(error), error);
	}
}

/** The message, with the lines of the user in the stack, for example in vitest.config.ts */
function withPlaces(error: unknown): string {
	const isOwn = error instanceof Error && error.name === "RunError";
	const stack = error instanceof Error && !isOwn ? (error.stack ?? "") : "";
	const places = stack
		.split("\n")
		.filter((line) => /^\s+at /.test(line) && !/node_modules|node:|<anonymous>\)/.test(line));
	return [errorText(error), ...places].join("\n");
}

/** A variable that is set already stays. Of several files the last one wins. Node itself refuses a missing file. */
function readEnvFiles(files: readonly string[]): void {
	for (const file of files.toReversed()) process.loadEnvFile(file);
}

async function loadRunner(): Promise<typeof import("@testurio/vitest/run")> {
	try {
		return await import("@testurio/vitest/run");
	} catch (error) {
		if (!isMissing(error)) throw error;
		throw runError(`testurio run needs ${PACKAGES.join(" and ")}.\n  Fix: ${await installLine()}`, error);
	}
}

function isMissing(error: unknown): boolean {
	if (!(error instanceof Error) || !("code" in error)) return false;
	return error.code === "ERR_MODULE_NOT_FOUND" && /['"](?:@testurio\/)?vitest(?:\/[\w-]+)?['"]/.test(error.message);
}

/** For the package manager of the project */
async function installLine(): Promise<string> {
	const { detect, resolveCommand } = await import("package-manager-detector");
	const agent = (await detect())?.agent ?? "npm";
	const line = resolveCommand(agent, "add", ["-D", ...PACKAGES]);
	return line ? [line.command, ...line.args].join(" ") : `npm install -D ${PACKAGES.join(" ")}`;
}
