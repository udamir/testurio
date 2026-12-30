/**
 * Runs the examples of the documentation as they are printed. Only their ports are replaced by free
 * ones, because other programs of the machine may use them.
 *
 * The examples of testurio/extend also run as a reader runs them: the files as printed, with node and against the
 * built package (pnpm build). So the texts of their failures are those of the pages.
 */

import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { checkBuilt } from "../helpers/run-vitest";
import { runModules } from "./run-modules";
import { blocksOf, compile, FILE_NAME, KIT_PAGES, modulesOf, ROOT_DIR, readPage } from "./snippets";

const PAGES = [
	"README.md",
	"docs-site/getting-started/introduction.md",
	"docs-site/getting-started/quick-start.md",
	"docs-site/getting-started/core-concepts.md",
	"docs-site/examples/http.md",
	"docs-site/examples/proxy.md",
	"docs-site/examples/websocket.md",
	"docs-site/examples/tcp.md",
	"docs-site/advanced/custom-protocol.md",
	"docs-site/advanced/custom-adapter.md",
	"docs-site/api/protocol-ws.md",
	"docs-site/api/core.md",
	"packages/protocol-tcp/README.md",
	"packages/protocol-ws/README.md",
	...KIT_PAGES,
];

it.each(PAGES)("T-PKG-07: the examples of %s pass without a warning", async (page) => {
	const ports = new Map<string, number>();
	const usePort = async (printed: string) => {
		if (printed !== "0" && !ports.has(printed)) ports.set(printed, await getFreePort());
	};
	const service = page === REST ? await startService() : undefined;
	const modules = modulesOf(page).filter(
		({ code }) => !(NEEDS_MORE.test(code) || (service && code.startsWith(`// ${SERVICE}\n`)))
	);
	for (const { source } of modules) {
		for (const [, printed] of source.matchAll(PORT)) await usePort(printed);
	}

	await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
	const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-examples-"));
	try {
		for (const { name, source } of modules) {
			const code = source.replaceAll(PORT, (text, printed) => `port: ${ports.get(printed) ?? text.slice(6)}`);
			await writeFile(path.join(directory, `${name}.ts`), code);
		}
		expect(await runModules(directory, modules)).toBeGreaterThan(0);
	} finally {
		await rm(directory, { recursive: true, force: true });
		await service?.stop();
	}
});

/** Blocks that need another test runner, a browser with a page (browser-examples.test.ts), a package that is not installed, or files of the reader */
const NEEDS_MORE =
	/from ['"](?:vitest(?:\/config)?|@testurio\/vitest(?:\/reporter)?|@testurio\/browser|msgpackr|\.\/generated\/.+)['"]|readFileSync\(/;

const PORT = /\bport: (\d+)/g;

// ─── The examples of testurio/extend ───

const run = promisify(execFile);
const [AUTHORS, UDP, REST] = KIT_PAGES;
/** The file of the page about a REST API that stands for the mail service */
const SERVICE = "mail-service.ts";
const KEY = "key-123";

/** The blocks of a page that begin with `// name.ts`, by that name */
function filesOf(page: string): Map<string, string> {
	return new Map(
		blocksOf(page).flatMap(({ code }) => {
			const name = FILE_NAME.exec(code)?.[1];
			return name ? [[name, code] as const] : [];
		})
	);
}

function fileOf(files: Map<string, string>, name: string): string {
	const code = files.get(name);
	if (code === undefined) throw new Error(`the page has no block that begins with // ${name}`);
	return code;
}

/** The text with a part of it replaced, which has to be there */
function changed(text: string, part: string, other: string): string {
	expect(text).toContain(part);
	return text.replace(part, other);
}

/** A folder where `node file.ts` runs the files as printed, against the built packages */
async function projectOf(files: Map<string, string>): Promise<string> {
	await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
	const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-kit-"));
	await mkdir(path.join(directory, "node_modules"));
	await symlink(path.join(ROOT_DIR, "packages/core"), path.join(directory, "node_modules/testurio"), "dir");
	await writeFile(path.join(directory, "package.json"), JSON.stringify({ type: "module" }));
	for (const [name, code] of files) await writeFile(path.join(directory, name), code);
	return directory;
}

async function runProgram(directory: string, name: string, env: Record<string, string> = {}): Promise<string> {
	const options = { cwd: directory, timeout: 30_000, env: { ...process.env, FORCE_COLOR: "0", ...env } };
	const { stdout, stderr } = await run(process.execPath, [name], options);
	return stripVTControlCharacters(stdout + stderr).trim();
}

/** Runs the service of the page on a free port. With `change` as after an update of the service */
async function startService(change = (code: string) => code) {
	const port = await getFreePort();
	const code = changed(fileOf(filesOf(REST), SERVICE), ".listen(4010", `.listen(${port}`);
	const directory = await projectOf(new Map([[SERVICE, change(code)]]));
	const child = spawn(process.execPath, [SERVICE], { cwd: directory, stdio: ["ignore", "pipe", "inherit"] });
	await once(child.stdout, "data");
	const env = { MAIL_URL: `http://localhost:${port}`, MAIL_API_KEY: KEY };
	const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
	Object.assign(process.env, env);
	return {
		env,
		stop: async () => {
			for (const [name, value] of Object.entries(before)) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
			child.kill();
			await once(child, "exit");
			await rm(directory, { recursive: true, force: true });
		},
	};
}

/** Failure texts of a page, in its order */
const textsOf = (page: string) => [...readPage(page).matchAll(/^```text\n(.*?)^```/gms)].map(([, text]) => text.trim());
/** How often it has asked within the time depends on the machine */
const steady = (text: string) => text.replace(/after \d+ms \/ \d+ attempt/, "after N ms / N attempt");

describe("T-20: the examples of a UDP server and of a REST API, as printed", () => {
	const directories: string[] = [];
	const project = async (page: string) => {
		const directory = await projectOf(filesOf(page));
		directories.push(directory);
		return directory;
	};
	beforeAll(() => checkBuilt(["core"]));
	afterAll(async () => {
		for (const directory of directories) await rm(directory, { recursive: true, force: true });
	});

	it("T-20: every block of the page for authors runs in Node", async () => {
		const files = filesOf(AUTHORS);
		const blocks = blocksOf(AUTHORS).filter(
			({ code, fragment, hidden }) => !fragment && !hidden && !FILE_NAME.test(code)
		);
		for (const [index, { code }] of blocks.entries()) files.set(`block-${index}.ts`, code);
		const directory = await projectOf(files);
		directories.push(directory);

		expect(files.size).toBeGreaterThan(5);
		// One of these fails with ERR_MODULE_NOT_FOUND when an import has no extension
		for (const name of files.keys())
			expect({ name, printed: await runProgram(directory, name) }).toMatchObject({ name });
	});

	it.each([UDP, REST])("T-20: the files of %s compile with the tsconfig.json of the page", async (page) => {
		const [, config] = /^```json\n(.*?"compilerOptions".*?)^```/ms.exec(readPage(page)) ?? [];
		const directory = await projectOf(filesOf(page));
		directories.push(directory);
		await writeFile(path.join(directory, "tsconfig.json"), config ?? "the page has none");
		const compiler = path.join(ROOT_DIR, "node_modules/typescript/bin/tsc");

		const { stdout } = await run(process.execPath, [compiler, "-p", directory]).catch(
			(error: { stdout: string }) => error
		);

		expect(stdout).toBe("");
	}, 60_000);

	it("T-20: the UDP server runs", async () => {
		const directory = await project(UDP);

		expect(await runProgram(directory, "metrics.ts")).toBe("true");
	});

	it("T-20: UDP: the text of a check that fails is that of the page", async () => {
		const files = filesOf(UDP);
		const directory = await project(UDP);
		const six = changed(fileOf(files, "metrics.ts"), "count === 5", "count === 6");
		await writeFile(
			path.join(directory, "metrics.ts"),
			changed(six, "console.log(result.passed)", "console.log(result.testCases[0]?.error)")
		);

		expect(textsOf(UDP)).toHaveLength(1);
		expect(await runProgram(directory, "metrics.ts")).toBe(textsOf(UDP)[0]);
	});

	it.each([
		["the mail is delivered", -1, (code: string) => code, KEY],
		["the text of a wrong key", 0, (code: string) => code, "bad-secret"],
		[
			"the text of a changed answer",
			1,
			(code: string) => changed(code, "const mail = { id:", "const mail = { messageId:"),
			KEY,
		],
		["the text of a missing delivery", 2, (code: string) => changed(code, "mail.status = 'delivered';", ""), KEY],
	])("T-20: REST API: %s", async (_, index, change, key) => {
		const directory = await project(REST);
		const service = await startService(change);
		try {
			const printed = await runProgram(directory, "mail.ts", { ...service.env, MAIL_API_KEY: key });

			expect(textsOf(REST)).toHaveLength(3);
			expect(steady(printed)).toBe(index < 0 ? "true" : steady(`false\n${textsOf(REST)[index]}`));
			expect(printed).not.toContain("bad-secret");
		} finally {
			await service.stop();
		}
	});
});

describe("T-20: what the pages of testurio/extend say", () => {
	it.each([UDP, REST])("T-20: the wrong uses of %s do not compile", (page) => {
		const blocks = blocksOf(page);
		const fragments = blocks.filter((block) => block.fragment);
		// One block of the page is no program, and it is that of the mistakes
		expect(fragments).toHaveLength(1);
		expect(readPage(page)).toMatch(/Mistakes are compile errors:\s+```ts fragment\n/);
		const [wrong] = fragments;
		const uses = wrong.code.split("\n").filter((line) => line.trim() !== "");
		expect(uses.length).toBeGreaterThanOrEqual(3);
		for (const use of uses) expect(use).toMatch(/^test\.use\(/);

		const expected = uses.map((use) => `\t// @ts-expect-error a wrong use\n\t${use}`).join("\n");
		const code = `testCase("wrong uses", (test) => {\n${expected}\n});\n`;
		const earlier = blocks.filter((block) => block.line < wrong.line);

		expect(compile(modulesOf(page, [...earlier, { ...wrong, code, fragment: false }]))).toEqual([]);
	}, 120_000);

	const modules = (page: string) =>
		blocksOf(page).filter(({ fragment, code }) => !fragment && /from ['"]testurio\/extend['"]/.test(code));

	it.each([AUTHORS, UDP, REST])("T-20: each module of %s has at most 60 lines", (page) => {
		const found = modules(page);

		expect(found.length).toBeGreaterThan(0);
		for (const { line, code } of found) {
			expect({ line, isShort: code.trimEnd().split("\n").length <= 60 }).toEqual({ line, isShort: true });
		}
	});

	it("T-20: the page for authors names each export of testurio/extend that the examples use", () => {
		const imports = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]testurio\/extend['"]/g;
		const used = [UDP, REST]
			.flatMap(modules)
			.flatMap(({ code }) => [...code.matchAll(imports)].flatMap(([, names]) => names.split(",")))
			.map((name) => name.trim().replace(/^type /, ""))
			.filter((name) => name !== "");
		const page = readPage(AUTHORS);

		expect(used).toContain("defineComponent");
		expect(used.filter((name) => !new RegExp(`\\b${name}\\b`).test(page))).toEqual([]);
	});
});
