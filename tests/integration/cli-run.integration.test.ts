/**
 * `testurio run`: options, config, exit codes and reports. It needs the built packages: pnpm build.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import getPort from "get-port";
import { describe, expect, it } from "vitest";
import { configFile, newFolder, packageFile, projectConfig } from "../helpers/command-files";
import {
	COMMAND_ENV,
	commandArguments,
	FIXTURES,
	type RunOptions,
	runNode,
	runVitest,
	type VitestRun,
} from "../helpers/run-vitest";

const run = (args: string[], options?: RunOptions) => runVitest(args, { ...options, command: true });

const lines = (run: Pick<VitestRun, "output">) => run.output.split("\n").filter((line) => /^\s+[✓×↓] .* > /.test(line));

describe("Options", { timeout: 90_000 }, () => {
	it("T-63: parts of file names, and the reporter of testurio", async () => {
		const result = await run(["basic", "order.test"]);
		expect(result.exitCode).toBe(0);
		expect(new Set([...result.tests.values()].map(({ file }) => file))).toEqual(
			new Set(["basic.test.ts", "order.test.ts"])
		);
		expect(result.output).toMatch(/✓ basic\.test\.ts > Users > Get user/);
	});

	it("T-63: a line of a file", async () => {
		const result = await run(["basic.test.ts:12"]);
		expect(result.named("passed")).toEqual(["At the top"]);
		const inFolder = await run(["kept/file-level.test.ts:6"]);
		expect(inFolder.named("passed")).toEqual(["proxy"]);
	});

	it("T-63: -t, --retry and --bail", async () => {
		const retried = await run(["retry.test.ts", "-t", "Users > Third try", "--retry", "2"]);
		expect(retried.exitCode).toBe(0);
		expect(retried.named("passed")).toEqual(["Users > Third try"]);

		const stopped = await run(["kept/a.test.ts", "--bail", "1"], { env: { FAIL: "a" } });
		expect(stopped.exitCode).toBe(1);
		expect(stopped.named("passed")).toEqual([]);
	});

	it("T-63: options of Vitest behind --; own flags win", async () => {
		const result = await run(["basic", "--retry", "0", "--", "--retry", "3", "-t", "Users", "--pool", "threads"], {
			env: { DEBUG: "vitest:pool" },
		});
		expect(result.exitCode).toBe(0);
		expect(result.named("passed")).toEqual(["Users > Get user", "Users > Create user"]);

		const retried = await run(["retry.test.ts", "--retry", "0", "--", "--retry", "3"]);
		expect(retried.named("passed")).toEqual(["Users > Always"]);
		const files = await run(["order.test", "--", "basic.test.ts", "--exclude", "order.test.ts"]);
		expect(new Set([...files.tests.values()].map(({ file }) => file))).toEqual(new Set(["basic.test.ts"]));
	});

	it("T-63: a wrong option of Vitest, and one that is not behind --", async () => {
		const unknown = await command(["basic", "--", "--pol", "threads"]);
		expect(unknown).toEqual({ exitCode: 1, output: "error [CLI_RUN]: Unknown option `--pol`\n" });
		const early = await command(["basic", "--pool", "threads"]);
		expect(early.exitCode).toBe(1);
		expect(early.output).toMatch(/unknown option '--pool'\n.*testurio run -- --pool threads/);
		const noValue = await command(["basic", "--timeout"]);
		expect(noValue.output).toBe("error: option '--timeout <ms>' argument missing\n");
		const nobody = await command(["basic", "--", "--project", "nobody"]);
		expect(nobody.output).toMatch(/^error \[CLI_RUN\]: No projects matched the filter "nobody"/);
	});

	it("T-63: --env-file, of which the last one wins, but not over a variable that is set", async () => {
		const folder = newFolder({ "1.env": "FIRST=1\nSECOND=1\nTHIRD=1\n", "2.env": "SECOND=2\nTHIRD=2\n" });
		const files = ["1.env", "2.env"].flatMap((file) => ["--env-file", path.join(folder, file)]);
		const result = await run(["command/variables", ...files], { env: { THIRD: "shell" } });
		expect(result.exitCode).toBe(0);
		expect(result.events).toEqual(["FIRST 1", "SECOND 2", "THIRD shell"]);

		const missing = await command(["command/variables", "--env-file", path.join(folder, "3.env")]);
		expect(missing.exitCode).toBeGreaterThan(0);
		expect(missing.output).toMatch(/3\.env/);
	});

	it("T-63: --help", async () => {
		const { exitCode, output } = await command(["--help"]);
		expect(exitCode).toBe(0);
		for (const flag of ["--test-name-pattern", "--parallel", "--no-parallel", "--env-file", "--config"]) {
			expect(output).toContain(flag);
		}
		for (const [flag, text] of [
			["--help", "vitest run [...filters]"],
			["--version", "vitest/5."],
		]) {
			const { output } = await command(["basic", "--", flag]);
			expect(output).toContain(text);
			expect(output).not.toContain("Test Files");
		}
	});
});

/** Without the JSON report */
async function command(
	args: string[],
	options: { env?: Record<string, string>; cwd?: string; node?: string[] } = {}
): Promise<Pick<VitestRun, "exitCode" | "output">> {
	const env = { ...COMMAND_ENV, ...options.env };
	return await runNode([...(options.node ?? []), ...commandArguments(args)], env, { cwd: options.cwd });
}

describe("Packages that are not installed", { timeout: 60_000 }, () => {
	const hook = ["--import", pathToFileURL(path.join(FIXTURES, "other-packages.mjs")).href];

	it.each(["@testurio/vitest", "vitest"])("T-64: %s", async (name) => {
		const result = await command(["basic"], { env: { MISSING: name }, node: hook });
		expect(result.exitCode).toBe(1);
		expect(result.output).toBe(
			"error [CLI_RUN]: testurio run needs @testurio/vitest and vitest.\n  Fix: pnpm add -D @testurio/vitest vitest\n"
		);
	});

	it("T-64: the line for npm", async () => {
		const cwd = newFolder({ "package-lock.json": "{}", "package.json": "{}" });
		const { output } = await command(["basic"], { env: { MISSING: "vitest" }, node: hook, cwd });
		expect(output).toContain("Fix: npm i -D @testurio/vitest vitest");
	});

	it("T-64: a version of Vitest that does not fit", async () => {
		const { exitCode, output } = await command(["basic"], { env: { OLD_VITEST: "4.1.0" }, node: hook });
		expect(exitCode).toBe(1);
		expect(output).toMatch(/^error \[CLI_RUN\]: .*4\.1\.0/);
		expect(output).toContain("Fix:");
	});

	it("T-64: generate does not need them", async () => {
		const spec = 'openapi: 3.0.3\ninfo: { title: T, version: "1" }\npaths: {}\n';
		const cwd = newFolder({ "api.yaml": spec });
		const [bin] = commandArguments([]);
		const env = { MISSING: "@testurio/vitest" };
		const { exitCode, output } = await runNode([...hook, bin, "generate", "api.yaml"], env, { cwd });
		expect({ exitCode, output }).toMatchObject({ exitCode: 0 });
		expect(existsSync(path.join(cwd, "api.schema.ts"))).toBe(true);
	});
});

describe("Reporters", { timeout: 90_000 }, () => {
	const recordingConfig = () =>
		configFile(
			`{ reporters: [{
	name: "own",
	onTestCaseComplete: ({ name }) => record(name),
	onComplete: () => { throw new Error("The report is full"); },
}] }`,
			`import { appendFileSync } from "node:fs";
const record = (event: string) =>
	appendFileSync(process.env.RECORD ?? "", JSON.stringify({ event: "own " + event, pid: process.pid }) + "\\n");`
		);

	it("T-65: --reporter default prints instead, and the reporters of testurio go on", async () => {
		const result = await run(["warnings.test.ts", "--reporter", "default", "-c", recordingConfig()]);
		expect(result.exitCode).toBe(1);
		expect(lines(result).filter((line) => line.includes("✓"))).toEqual([]);
		expect(result.output.match(/^ +Tests {2}/gm)).toHaveLength(1);
		expect(result.only("own")).toEqual(["own Unused mock", "own Unused mock"]);
		expect(result.output).toContain("The report is full");
		// The default reporter does not show the warning of a test that passes
		const passed = await command(["warnings.test.ts", "-t", "Default", "--reporter", "default"]);
		expect(passed.exitCode).toBe(0);
		expect(passed.output.match(/onRequest\("work"\).* was never called/g)).toHaveLength(1);
	});

	it("T-65: --reporter default, and the process of a file ends", async () => {
		const result = await run(["reports/crash", "--reporter", "default", "-c", recordingConfig()], {
			env: { CRASH: "test" },
		});
		expect(result.exitCode).toBe(1);
		expect(result.only("own")).toEqual(["own Passes", "own First", "own Second"]);
	});

	it("T-65: --reporter default, and errors outside of the scenarios", async () => {
		const config = configFile(
			`{ reporters: [{ name: "own", onError: ({ message }, { scenario }) => record(scenario.name + ": " + message) }] }`,
			`import { appendFileSync } from "node:fs";
const record = (event: string) =>
	appendFileSync(process.env.RECORD ?? "", JSON.stringify({ event: "own " + event, pid: process.pid }) + "\\n");`
		);
		const result = await run(["reports/outside/late", "--reporter", "default", "-c", config], {
			env: { OUTSIDE: "reject" },
		});
		expect(result.exitCode).toBe(1);
		expect(result.only("own")).toEqual(["own reports/outside/late.test.ts: Unhandled Rejection: nobody waits"]);
	});

	it("T-65: one output on the terminal, and all files", async () => {
		const folder = newFolder();
		const vitestConfig = projectConfig(
			folder,
			`base.test.reporters = [
	"verbose",
	new DefaultReporter(),
	new TesturioReporter({ verbose: true, reporters: [{ name: "a", onTestCaseComplete: ({ name }) => record("vitest " + name) }] }),
	["junit", { outputFile: ${JSON.stringify(path.join(folder, "junit.xml"))} }],
	{ onTestRunEnd: () => record("vitest end") },
];`
		);
		const args = [
			"basic",
			"-t",
			"Users",
			"-c",
			recordingConfig(),
			"--reporter",
			"junit",
			"--",
			"--config",
			vitestConfig,
		];
		const result = await command(args, { env: { RECORD: path.join(folder, "events") } });
		expect(result.exitCode, result.output).toBe(0);
		expect(result.output.match(/✓ basic\.test\.ts > Users > Get user/g)).toHaveLength(1);
		expect(result.output.match(/^ +Tests {2}/gm)).toHaveLength(1);
		// `verbose` of the reporter in vitest.config.ts counts
		expect(result.output).toMatch(/✓ 1 Request work/);
		expect(readFileSync(path.join(folder, "junit.xml"), "utf8")).toContain('name="Users &gt; Get user"');
		expect(result.output.match(/JUNIT report written/g)).toHaveLength(1);
		const events = readFileSync(path.join(folder, "events"), "utf8");
		for (const event of ["own Get user", "vitest Get user", "vitest end"]) {
			expect(events.split(`"${event}"`), event).toHaveLength(2);
		}
	});

	it("T-65: --output-file", async () => {
		const file = path.join(newFolder(), "out/junit.xml");
		const result = await command(["basic", "--reporter", "junit", "--output-file", file]);
		expect(result.exitCode).toBe(0);
		expect(readFileSync(file, "utf8")).toContain("<testsuites");
	});

	it("T-65: --output-file beside a reporter without a file, and in the place of the file in vitest.config.ts", async () => {
		const [folder, file] = [newFolder(), path.join(newFolder(), "junit.xml")];
		const config = projectConfig(folder, `base.test.reporters = [["junit", { outputFile: "${folder}/never.xml" }]];`);
		const names = ["--reporter", "github-actions", "--reporter", "junit"];
		const result = await command(["basic", ...names, "--output-file", file, "--", "--config", config]);
		expect(result.exitCode, result.output).toBe(0);
		expect(readFileSync(file, "utf8")).toMatch(/^<\?xml .*\n<testsuites/);
		expect(existsSync(path.join(folder, "never.xml"))).toBe(false);
	});

	it.each([
		["html", ["--reporter", "html"]],
		["two of them", ["--reporter", "junit", "--reporter", "json"]],
		["none", []],
	])("T-65: --output-file needs one reporter that writes a file: %s", async (_, flags) => {
		const [file, other] = [1, 2].map((name) => path.join(newFolder(), `${name}`));
		const refused = await command(["basic", ...flags, "--output-file", file]);
		expect(refused.exitCode).toBe(1);
		const [, fix = ""] =
			/^error \[CLI_RUN\]: --output-file: needs one --reporter of junit, json or blob\. For several: -- (.*)/.exec(
				refused.output
			) ?? [];
		if (flags.length < 4) return expect(fix).not.toBe("");
		const files = [file, other];
		const options = fix.split(" ").map((option, index) => option.replace("<path>", files[index]));
		expect((await command(["basic", ...flags, "--", ...options])).exitCode).toBe(0);
		expect(readFileSync(file, "utf8")).toMatch(/^<\?xml/);
		expect(JSON.parse(readFileSync(other, "utf8")).success).toBe(true);
	});

	const EXTENDED = `class Chat extends TesturioReporter {
	async onTestRunEnd(...run) { await super.onTestRunEnd(...run); console.log("Chat: " + run[0].length + " file"); }
}
base.test.reporters = [new Chat({ reporters: [{ name: "chat", onTestCaseComplete: ({ name }) => record("chat " + name) }] })];`;

	it("T-65: a class that extends TesturioReporter prints instead of ours, with the options of the command", async () => {
		const folder = newFolder();
		const config = ["--", "--config", projectConfig(folder, EXTENDED)];
		const args = ["basic", "kept/a.test", "kept/b.test", "-c", recordingConfig(), "--verbose", ...config];
		const env = { RECORD: path.join(folder, "events") };
		const result = await command(args, { env });
		expect(result.exitCode, result.output).toBe(0);
		expect(result.output).toContain("Chat: 3 file");
		expect(result.output.match(/^ +Tests {2}/gm)).toHaveLength(1);
		expect(result.output.match(/✓ basic\.test\.ts > Users > Get user/g)).toHaveLength(1);
		expect(result.output).toMatch(/✓ 1 Request work/);
		const events = readFileSync(env.RECORD, "utf8");
		for (const event of ["own Get user", "chat Get user", "start run"]) {
			expect(events.split(`"${event}"`), event).toHaveLength(2);
		}
	});

	it.each([
		["--reporter dot", ["--reporter", "dot"], EXTENDED, /--reporter dot: .*reporter Chat.*Fix: remove the flag/],
		[
			"two of them",
			[],
			`${EXTENDED}\nbase.test.reporters.push(new (class Mail extends TesturioReporter {})());`,
			/Chat and Mail.*Fix: keep one of them/,
		],
	])("T-65: a class that extends TesturioReporter cannot share the terminal: %s", async (_, flags, changes, text) => {
		const result = await command(["basic", ...flags, "--", "--config", projectConfig(newFolder(), changes)]);
		expect(result.exitCode).toBe(1);
		expect(result.output).toMatch(/^error \[CLI_RUN\]: /);
		expect(result.output).toMatch(text);
	});

	it.each<[string, string[], Record<string, string>, number]>([
		["the default", [], {}, 0],
		["--view plain", ["--view", "plain"], {}, 0],
		["--view live", ["--view", "live"], {}, 1],
		["--view live in CI", ["--view", "live"], { CI: "1" }, 1],
	])("T-118: without a terminal there are only lines that stay: %s", async (_, flags, env, notes) => {
		const { exitCode, output } = await command(["basic", ...flags], { env });
		expect(exitCode, output).toBe(0);
		expect(output).not.toContain("\u001b");
		expect(output.split("The live view needs a terminal.")).toHaveLength(notes + 1);
		expect(output.match(/✓ basic\.test\.ts > Users > Get user/g)).toHaveLength(1);
	});

	it.each([["dot"], ["verbose"]])("T-109: --view beside --reporter %s is an error", async (name) => {
		const text = `error [CLI_RUN]: --view: --reporter ${name} prints instead of testurio. Fix: remove one of them.`;
		for (const args of [
			["--reporter", name],
			["--", "--reporter", name],
		]) {
			const refused = await command(["basic", "--view", "plain", ...args]);
			expect(refused.exitCode).toBe(1);
			expect(refused.output).toContain(text);
		}
		// Not that of the config, which is for the runs without the flag
		const accepted = await command(["basic", "--reporter", name, "-c", configFile('{ view: "live" }')]);
		expect(accepted.exitCode, accepted.output).toBe(0);
		expect(accepted.output).not.toContain("The live view");
		expect((await command(["basic", "--view", "plain", "--reporter", "github-actions"])).exitCode).toBe(0);
	});

	it.each([["plain"], ["live"]])("T-65: --reporter @testurio/vitest/reporter is there already: %s", async (view) => {
		for (const args of [
			["--reporter", "@testurio/vitest/reporter"],
			["--", "--reporter", "@testurio/vitest/reporter"],
		]) {
			const { exitCode, output } = await command(["basic", "--view", view, ...args]);
			expect(exitCode, output).toBe(0);
			expect(output.match(/✓ basic\.test\.ts > Users > Get user/g)).toHaveLength(1);
			expect(output.match(/Test Files/g)).toHaveLength(1);
			expect(output).not.toContain("remove ");
		}
	});

	it("T-65: one Allure report, or an error when both config files name one", async () => {
		const folder = newFolder();
		const results = path.join(folder, "allure");
		const allure = `new AllureReporter({ resultsDir: ${JSON.stringify(results)} })`;
		const vitestConfig = projectConfig(
			folder,
			`base.test.reporters = [new TesturioReporter({ reporters: [${allure}] })];`
		);
		const own = configFile(
			`{ reporters: [${allure}] }`,
			`import { AllureReporter } from ${JSON.stringify(packageFile("reporter-allure/dist/index.mjs"))};`
		);
		const both = await command(["basic", "-c", own, "--", "--config", vitestConfig]);
		expect(both.exitCode).toBe(1);
		expect(both.output).toMatch(
			/^error \[CLI_RUN\]: The reporter "allure" is in run\.reporters of testurio\.config\.ts and in TesturioReporter of vitest\.config\.ts, .*\n +Fix: remove it from testurio\.config\.ts/
		);
		expect(existsSync(results)).toBe(false);

		expect((await command(["basic", "--", "--config", vitestConfig])).exitCode).toBe(0);
		const names = readdirSync(results)
			.filter((file) => file.endsWith("-result.json"))
			.map((file) => JSON.parse(readFileSync(path.join(results, file), "utf8")).name);
		expect(names.length).toBeGreaterThan(0);
		expect(new Set(names).size).toBe(names.length);
	});

	it("T-65: GitHub Actions gets its lines", async () => {
		const env = { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: path.join(newFolder(), "summary.md") };
		const result = await command(["warnings.test.ts"], { env });
		expect(result.output).toContain("::error file=");
		expect(result.output).toContain("::warning file=");
	});

	it("T-70: JUnit and JSON", async () => {
		const file = path.join(newFolder(), "junit.xml");
		const files = ["warnings.test.ts", "stop.test.ts", "reports/secrets"];
		const result = await run([...files, "--reporter", "junit", "--output-file", file]);
		expect(result.exitCode).toBe(1);
		const junit = readFileSync(file, "utf8");
		const [, attributes] = /<testcase ([^>]*name="Default &gt; Unused mock"[^>]*)>/.exec(junit) ?? [];
		expect(attributes).toContain('classname="warnings.test.ts"');
		expect(Number(/time="([\d.]+)"/.exec(attributes)?.[1])).toBeGreaterThan(0);
		expect(junit).toMatch(/<property name="warning" value="[^"]*was never called/);
		expect(junit).toMatch(/<failure message="[^"]*was never called/);
		expect(junit).toContain("the port stays open");
		expect(result.named("passed")).toEqual(
			expect.arrayContaining(["Default > Unused mock", "Component > Create order", "Login > Passes"])
		);
		expect(result.named("failed")).toContain("Strict > Unused mock");
		const everything = junit + result.output + JSON.stringify([...result.tests.values()]);
		expect(everything).toContain("***");
		expect(everything).not.toMatch(/s3cret/);
	});
});

describe("testurio.config", { timeout: 90_000 }, () => {
	const SECTION = { timeout: 200 };
	const forms: Array<[string, string]> = [
		["testurio.config.ts", `const run: { timeout: number } = ${JSON.stringify(SECTION)};\nexport default { run };\n`],
		["testurio.config.js", `module.exports = { run: ${JSON.stringify(SECTION)} };\n`],
		["testurio.config.yaml", "run:\n  timeout: 200\ngenerate:\n  sources:\n    - input: ./not-there/\n"],
	];

	it.each(forms)("T-67: %s in the current folder", async (name, text) => {
		const cwd = newFolder({ [name]: text });
		const result = await run(["command/duration", "--", "--root", FIXTURES], { cwd });
		expect(result.named("failed")).toEqual(["No limit > Takes 600 ms", "Own limit > Takes 600 ms"]);
	});

	it("T-67: none, and -c", async () => {
		expect((await command(["basic"])).exitCode).toBe(0);
		const missing = await command(["basic", "-c", "nobody.config.ts"]);
		expect(missing.exitCode).toBe(1);
		expect(missing.output).toMatch(/^error \[CLI_CONFIG\]: nobody\.config\.ts: Config file not found/);
		const wrong = await command(["basic", "-c", configFile("{ paralel: true, retry: 2 }")]);
		expect(wrong.exitCode).toBe(1);
		expect(wrong.output).toContain('  - run.paralel: unknown option, did you mean "parallel"?\n');
		expect(wrong.output).toContain("  - run.retry: this is an option of Vitest, set it in vitest.config.ts\n");
	});

	it("T-67: the section that `testurio init` writes, without its comment signs", async () => {
		const cwd = newFolder();
		const [bin] = commandArguments([]);
		expect((await runNode([bin, "init"], {}, { cwd })).exitCode).toBe(0);
		const file = path.join(cwd, "testurio.config.ts");
		// Without an installed @testurio/cli
		const text = readFileSync(file, "utf8").replace(/^import .*$/m, "const defineConfig = <T,>(config: T) => config;");
		expect(text).toContain("  // run: {");
		writeFileSync(file, text.replace(/^ {2}\/\/ (run: \{|\}| )/gm, "  $1"));

		const result = await run(["--", "--root", cwd], { cwd });
		expect(result.exitCode).toBe(1);
		expect(result.output).toContain("No test files found");
		expect(result.output).toContain("include: tests/**/*.test.ts");
	});

	it("T-67: include and exclude", async () => {
		const include = 'include: ["{basic,order,flow}.test.ts"], exclude: ["flow*"]';
		const result = await run(["-c", configFile(`{ ${include} }`)]);
		expect(new Set([...result.tests.values()].map(({ file }) => file))).toEqual(
			new Set(["basic.test.ts", "order.test.ts"])
		);
		const config = "command/isolated/isolated.config.ts";
		const withProjects = await run(["-c", configFile(`{ ${include} }`)], { config });
		expect(withProjects.exitCode).toBe(1);
		expect(withProjects.output).toMatch(
			/^error \[CLI_RUN\]: run\.include: vitest\.config\.ts has projects\. Fix: set "include" in each of them\./
		);
	});
});

describe("T-40: limits and warnings", { timeout: 90_000 }, () => {
	it.each([
		["nothing", [], "{}", ["No limit"]],
		["run.timeout", [], "{ timeout: 200 }", []],
		["run.timeout is no limit for a scenario with its own", [], "{ timeout: 0 }", ["No limit"]],
		["--timeout wins", ["--timeout", "5000"], "{ timeout: 200 }", ["No limit", "Own limit"]],
		["--timeout 0", ["--timeout", "0"], "{ timeout: 200 }", ["No limit", "Own limit"]],
	])("%s", async (_, flags, section, passed) => {
		const result = await run(["command/duration", ...flags, "-c", configFile(section)]);
		expect(result.tests.size).toBe(2);
		expect(result.named("passed")).toEqual(passed.map((name) => `${name} > Takes 600 ms`));
		for (const name of result.named("failed")) {
			expect(result.tests.get(name)?.errors[0]).toMatch(/did not finish within [23]00 ms/);
		}
	});

	it.each([
		["nothing", [], "{}", 1],
		["the flag", ["--fail-on-warnings"], "{}", 2],
		["the config", [], "{ failOnWarnings: true }", 2],
	])("failOnWarnings by %s", async (_, flags, section, failed) => {
		const result = await run(["warnings.test.ts", ...flags, "-c", configFile(section)]);
		expect(result.named("failed")).toHaveLength(failed);
	});
});

describe("Files at the same time", { timeout: 90_000 }, () => {
	/** The highest number of files that ran at the same time */
	function mostAtOnce({ events }: VitestRun): number {
		let [now, most] = [0, 0];
		for (const event of events) {
			if (event.startsWith("enter")) most = Math.max(most, ++now);
			if (event.startsWith("leave")) now--;
		}
		return most;
	}

	it("T-68: one after another by default, with one port for all", async () => {
		const result = await run(["command/one-port"], { env: { PORT: `${await getPort()}` } });
		expect(result.exitCode).toBe(0);
		expect(mostAtOnce(result)).toBe(1);
		expect(result.pids.size).toBe(4);
	});

	const parallel = ["--", "--file-parallelism"];
	it.each<[string, string[], string, boolean]>([
		["--parallel", ["--parallel"], "{}", true],
		["run.parallel", [], "{ parallel: true }", true],
		["--no-parallel over run.parallel", ["--no-parallel"], "{ parallel: true, maxWorkers: 4 }", false],
		["--parallel over run.parallel", ["--parallel"], "{ parallel: false }", true],
		["behind -- over run.parallel", parallel, "{ parallel: false }", true],
		["--no-parallel over behind --", ["--no-parallel", ...parallel], "{}", false],
	])("T-68: %s", async (_, flags, section, isParallel) => {
		const result = await run(["command/one-port", "-c", configFile(section), ...flags]);
		expect(result.exitCode).toBe(0);
		expect(mostAtOnce(result) > 1).toBe(isParallel);
	});

	it.each<[string, string[], string]>([
		["--max-workers", ["--parallel", "--max-workers", "2"], "{}"],
		["run.maxWorkers", [], "{ parallel: true, maxWorkers: 2 }"],
		["--max-workers over run.maxWorkers", ["--max-workers", "2"], "{ parallel: true, maxWorkers: 4 }"],
	])("T-68: %s", async (_, flags, section) => {
		const result = await run(["command/one-port", "-c", configFile(section), ...flags]);
		expect(mostAtOnce(result)).toBe(2);
	});

	it("T-68: `fileParallelism` of vitest.config.ts, for one project of several", async () => {
		const config = "command/isolated/isolated.config.ts";
		const env = { THIRD_PROJECT: "1" };
		const result = await run(["command/one-port", "kept/c", "--", "--project", "fast"], { config, env });
		expect(result.exitCode, result.output).toBe(0);
		expect(mostAtOnce(result)).toBeGreaterThan(1);
		const flags = ["command/one-port", "--no-parallel", "--", "--project", "fast"];
		expect(mostAtOnce(await run(flags, { config, env }))).toBe(1);
	});

	it.each([
		["one after another", [], 1],
		["--parallel", ["--parallel", "--max-workers", "2"], 2],
	])("T-68: a project without settings: %s", async (_, flags, most) => {
		const config = "command/isolated/isolated.config.ts";
		const args = ["command/one-port", ...flags, "--", "--project", "fast"];
		expect(mostAtOnce(await run(args, { config, env: { THIRD_PROJECT: "plain" } }))).toBe(most);
	});
});

describe("Exit codes", { timeout: 90_000 }, () => {
	const NAMES = 'Fix: names are joined with " > ", as in the output. ';
	const noMatch = (filter: string, fix = NAMES) =>
		`error [CLI_RUN]: No test matches ${filter}. ${fix}--pass-with-no-tests accepts an empty run.\n`;
	const onlySkipped = (filter: string) =>
		`error [CLI_RUN]: All tests that match ${filter} are skipped. --pass-with-no-tests accepts it.\n`;

	it.each<[string, string[], number, (RegExp | string)?]>([
		["passed", ["basic"], 0],
		["failed", ["retry.test.ts"], 1],
		["one is skipped by the user", ["basic", "command/skipped"], 0],
		["all are skipped by the user", ["command/skipped"], 0],
		["no file", ["nobody"], 1, /No test files found/],
		["no file is accepted", ["nobody", "--pass-with-no-tests"], 0],
		["no match", ["basic", "-t", "nobody"], 1, noMatch('-t "nobody"')],
		["a match that `skip` leaves out", ["command/skipped", "-t", "Not ready"], 1, onlySkipped('-t "Not ready"')],
		["a match that leaves itself out", ["command/skipped", "-t", "Skips"], 1, onlySkipped('-t "Skips"')],
		["only skipped tests are accepted", ["command/skipped", "-t", "Not ready", "--pass-with-no-tests"], 0],
		["no match but a skipped test", ["command/skipped", "-t", "nobody"], 1, noMatch('-t "nobody"')],
		["no match behind --", ["basic", "--", "-t", "nobody"], 1, noMatch('-t "nobody"')],
		["tags that nobody knows", ["basic", "--", "--tagsFilter", "nobody"], 1, /cannot apply "nobody" tag pattern/],
		["no match is accepted", ["basic", "-t", "nobody", "--pass-with-no-tests"], 0],
		["a file that cannot be loaded", ["command/broken"], 1, /This file cannot be loaded/],
		["an error outside of tests", ["command/outside"], 1, /Nobody has caught this/],
		["a failed stop", ["stop.test.ts"], 1, /the port stays open/],
		["a shard without the test", ["basic", "order.test", "--shard", "1/2", "-t", "At the top"], 0],
		["the shard with the test", ["basic", "order.test", "--shard", "2/2", "-t", "At the top"], 0],
	])("T-69: %s", async (_, args, code, text = /^/) => {
		const { exitCode, output } = await command(args);
		expect(exitCode, output).toBe(code);
		if (typeof text === "string") expect(output).toContain(text);
		else expect(output).toMatch(text);
		if (code === 0) expect(output).not.toContain("error [");
	});

	it("T-69: a file that cannot be loaded is not a filter without a match", async () => {
		const { exitCode, output } = await command(["command/broken", "-t", "Users"]);
		expect(exitCode).toBe(1);
		expect(output).toMatch(/This file cannot be loaded/);
		expect(output).not.toContain("No test matches");
	});

	it("T-69: a filter that is only behind --", async () => {
		const config = projectConfig(newFolder(), 'base.test.tags = [{ name: "slow" }];');
		const filter = ["--", "--tagsFilter", "slow", "--config", config];
		const { exitCode, output } = await command(["basic", ...filter]);
		expect(exitCode).toBe(1);
		expect(output).toContain(noMatch('--tagsFilter "slow"', ""));
		const both = await command(["basic", "-t", "Users", ...filter]);
		expect(both.exitCode).toBe(1);
		expect(both.output).toContain(noMatch('-t "Users" and --tagsFilter "slow"'));
		expect((await command(["basic", "--pass-with-no-tests", ...filter])).exitCode).toBe(0);
	});

	it("T-69: the command ends, also when the config keeps something running", async () => {
		const { exitCode } = await command(["basic", "-c", configFile("{}", "setInterval(() => {}, 1000);")]);
		expect(exitCode).toBe(0);
	});

	const alive = "setInterval(() => {}, 1000);";
	it.each<[string, () => string[], RegExp]>([
		["the section run", () => ["-c", configFile("{ paralel: true }", alive)], /run\.paralel: unknown option/],
		["a flag", () => ["--timeout", "abc", "-c", configFile("{}", alive)], /--timeout: /],
		["an option behind --", () => ["-c", configFile("{}", alive), "--", "--pol", "x"], /Unknown option `--pol`/],
		["the help of Vitest", () => ["-c", configFile("{}", alive), "--", "--help"], /vitest run \[\.\.\.filters\]/],
		[
			"vitest.config.ts",
			() => ["--", "--config", projectConfig(newFolder(), `${alive}\nthrow new Error("my config is broken");`)],
			/my config is broken/,
		],
	])("T-69: the command ends before a run, when the config keeps something running: %s", async (_, args, text) => {
		const start = Date.now();
		const { exitCode, output } = await command(["basic", ...args()]);
		expect(Date.now() - start).toBeLessThan(15_000);
		expect(output).toMatch(text);
		expect(exitCode).toBe(text.source.includes("filters") ? 0 : 1);
	});

	it("T-69: `.only` fails in CI", async () => {
		expect((await run(["only.test.ts"])).exitCode).toBe(0);
		const { exitCode, output } = await command(["only.test.ts"], { env: { CI: "1" } });
		expect(exitCode).toBe(1);
		expect(output).toMatch(/Unexpected \.only modifier/);
	});
});

describe("Shards", { timeout: 120_000 }, () => {
	it("T-71: two shards, one merged report, Allure and coverage", async () => {
		const folder = newFolder();
		const blobs = path.join(folder, "blobs");
		const allure = path.join(folder, "allure");
		const reporter = packageFile("reporter-allure/dist/index.mjs");
		const config = configFile(
			`{ reporters: [new AllureReporter({ resultsDir: ${JSON.stringify(allure)}, includePayloads: true })] }`,
			`import { AllureReporter } from ${JSON.stringify(reporter)};`
		);
		const files = ["command/one-port", "warnings.test.ts", "basic.test.ts"];
		const coverage = ["--coverage", "--", "--coverage.reporter=json", `--coverage.reportsDirectory=${folder}/coverage`];
		const seen: string[][] = [];
		for (const shard of [1, 2]) {
			const result = await run([
				...files,
				...["--shard", `${shard}/2`, "--reporter", "blob", "--output-file", path.join(blobs, `${shard}.json`)],
				...coverage,
			]);
			expect(result.output, result.output).toContain("Test Files");
			seen.push([...new Set([...result.tests.values()].map(({ file }) => file))]);
		}
		// Each file once
		expect(seen.map((list) => list.length)).toEqual([3, 3]);
		expect(new Set(seen.flat()).size).toBe(6);

		const merged = await run(["-c", config, ...coverage, `--merge-reports=${blobs}`]);
		// A test case of warnings.test.ts fails
		expect(merged.exitCode).toBe(1);
		expect(merged.tests.size).toBe(12);
		for (const name of ["file 1 > Work", "file 4 > Work", "Default > Unused mock", "Users > Get user"]) {
			expect(
				lines(merged).filter((line) => line.includes(name)),
				name
			).toHaveLength(1);
		}
		expect(merged.output).toMatch(/Warnings {2}\d/);
		expect(readdirSync(path.join(folder, "coverage"))).toContain("coverage-final.json");
		const results = readdirSync(allure)
			.filter((file) => file.endsWith("-result.json"))
			.map((file) => JSON.parse(readFileSync(path.join(allure, file), "utf8")));
		expect(results.map(({ name }) => name).filter((name) => name === "Work")).toHaveLength(4);
		// plain tests of Vitest are not test cases of testurio
		expect(results).toHaveLength(10);
		expect(results.every(({ steps }) => steps.length > 0)).toBe(true);
	});
});
