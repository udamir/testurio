export type CliErrorCode =
	| "CLI_CONFIG"
	| "CLI_INPUT"
	| "CLI_PARSE"
	| "CLI_INVALID_SPEC"
	| "CLI_NAME_CONFLICT"
	| "CLI_OUTPUT"
	| "CLI_RUN";

/**
 * An error that the user can correct. The command prints it as `error [CODE]: text`.
 */
export class CliError extends Error {
	override readonly name = "CliError";

	constructor(
		readonly code: CliErrorCode,
		message: string,
		readonly details: Record<string, unknown> = {},
		cause?: unknown
	) {
		super(message, { cause });
	}
}

/** The text of anything that was thrown. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function configError(file: string, reason: string, issues: string[] = [], cause?: unknown): CliError {
	const message = `${file}: ${reason}\n  Fix: run "testurio init" to create a config, or pass --config <path>.`;
	return new CliError("CLI_CONFIG", message, { file, reason, issues }, cause);
}

/** Node.js cannot run the config as it is, and no TypeScript is there that can compile it. */
export function typeScriptConfigError(file: string, reason: string, cause: unknown): CliError {
	const message =
		`${file}: ${reason}\n` +
		"  Node.js runs TypeScript files by removing their types.\n" +
		"  Fix: import types with `import type`, write the extension in imports of files, use no enums or namespaces,\n" +
		'  and in a project of type "commonjs" name imported files .mts. Or install TypeScript 5 or 6 to compile the config.';
	return new CliError("CLI_CONFIG", message, { file, reason, issues: [] }, cause);
}

export function inputError(input: string, reason: string): CliError {
	const message = `Cannot read input "${input}": ${reason}. Supported: .yaml, .yml, .json (OpenAPI), .proto (gRPC).`;
	return new CliError("CLI_INPUT", message, { input, reason });
}

export function parseError(
	source: { language: "YAML" | "JSON" | "Protobuf"; file: string; line?: number; column?: number },
	reason: string,
	cause?: unknown
): CliError {
	const place = [source.file, source.line, source.column].filter((part) => part !== undefined).join(":");
	const message = `Failed to parse ${source.language} at ${place}\n  ${reason}`;
	return new CliError("CLI_PARSE", message, { ...source, reason }, cause);
}

export function invalidSpecError(file: string, issues: string[], cause?: unknown): CliError {
	const list =
		issues.length === 1
			? `  ${issues[0]}\n\n  Fix this and re-run.`
			: `  Found ${issues.length} error(s):\n${issues.map((issue, index) => `  ${index + 1}. ${issue}`).join("\n")}\n\n  Fix these and re-run.`;
	return new CliError(
		"CLI_INVALID_SPEC",
		`Invalid OpenAPI spec.\n  Input: ${file}\n\n${list}`,
		{ file, issues },
		cause
	);
}

export function nameConflictError(
	name: string,
	file: string,
	first: string,
	second: string,
	reason?: string
): CliError {
	const message =
		`"${name}" is generated twice in ${file}: from ${first} and from ${second}.\n` +
		(reason ? `  ${reason}\n` : "") +
		"  Fix: rename one of them, add an explicit operationId, or generate the packages into separate files.";
	return new CliError("CLI_NAME_CONFLICT", message, { name, file, first, second });
}

export function outputError(output: string, reason: string, cause?: unknown): CliError {
	return new CliError("CLI_OUTPUT", `Cannot write ${output}: ${reason}.`, { output, reason }, cause);
}

/** The tests cannot run */
export function runError(message: string, cause?: unknown): CliError {
	return new CliError("CLI_RUN", message, {}, cause);
}
