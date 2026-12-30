/**
 * The declarations of modules that are built with testurio/extend: of every module of tests/kit, and of components
 * that a project exports, also with withLogin(). They are made against the built package (pnpm build), as a project
 * that installs it does, with `declaration: true` and three compilers.
 */

import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkBuilt } from "../helpers/run-vitest";

const run = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(ROOT_DIR, "temp", `extend-declarations-${process.pid}`);
const KIT = path.join(ROOT_DIR, "tests/kit");
const COMPILERS = ["typescript-5", "typescript-6", "typescript"];
const FORMATS = ["module", "commonjs"];

/** Exported values without a written type: the compiler has to name every type of each */
const EXPORTED = `
import {
	type AsyncServer, Client, type DataSourceAdapter, HttpProtocol, type IAsyncProtocol, type IMQAdapter, type TestCaseBuilder,
} from "testurio";
import { withSteps } from "testurio/extend";
import { kitAsyncServer } from "./kit/async-server.js";
import { kitClient } from "./kit/client.js";
import { mailService } from "./kit/mail.js";
import { mailClient } from "./kit/mail-client.js";
import { kitAsyncClient, kitDataSource, kitPublisher, kitSubscriber } from "./kit/rest.js";
import { kitServer } from "./kit/server.js";
import { terminal } from "./kit/terminal.js";
import { withLogin } from "./kit/with-login.js";

export interface Users {
	login: {
		request: { method: "POST"; path: "/login"; body: { user: string } };
		response: { code: 200; body: { token: string } };
	};
}
interface Topics {
	users: { name: string };
}

const protocol = new HttpProtocol<Users>();
const address = { host: "localhost", port: 0 };

export const native = withLogin(new Client("native", { protocol, targetAddress: address }));
export const more = withSteps(native, () => ({ ping: () => {} }));
export const till = terminal("till", { parts: { amount: "field", pay: "key" } as const, dir: "screens" });
export const mail = mailService("mail", { url: () => "", key: "" });
export const mailSteps = mailClient("mail", () => address, "");
export const server = <P extends Parameters<typeof kitServer>[1]["protocol"]>(of: P) =>
	kitServer("shop", { protocol: of, listenAddress: address });
export const api = <P extends Parameters<typeof kitClient>[1]["protocol"]>(of: P) =>
	kitClient("api", { protocol: of, targetAddress: address });
export const chat = <P extends IAsyncProtocol>(of: P) => kitAsyncServer("chat", { protocol: of, listenAddress: address });
export const ann = <P extends IAsyncProtocol>(of: P) => kitAsyncClient("ann", { protocol: of, targetAddress: address });
export const connected = <P extends IAsyncProtocol>(test: TestCaseBuilder, of: AsyncServer<P>) =>
	test.use(of).waitConnection("a");
export const data = <C>(adapter: DataSourceAdapter<C>) => kitDataSource("db", adapter);
export const out = (adapter: IMQAdapter<{ payload: unknown }>) => kitPublisher<Topics>("out", adapter);
export const inbox = (adapter: IMQAdapter<{ payload: unknown }>) => kitSubscriber<Topics>("in", adapter);
`;

/** Components of the kit over HttpProtocol, as a file with the components of a project exports them */
const OVER_HTTP = `
import { HttpProtocol } from "testurio";
import { kitClient } from "./kit/client.js";
import { kitServer } from "./kit/server.js";
import { withLogin } from "./kit/with-login.js";
import type { Users } from "./exported.js";

const protocol = new HttpProtocol<Users>();
const address = { host: "localhost", port: 0 };

export const shop = kitServer("shop", { protocol, listenAddress: address });
export const api = kitClient("api", { protocol, targetAddress: address });
export const own = withLogin(kitClient("own", { protocol, targetAddress: address }));
`;

/** A project that has the declarations only */
const CONSUMER = `
import type { TestCaseBuilder } from "testurio";
import { mailSteps, more, native, till } from "./exported.js";

export const uses = (test: TestCaseBuilder) => {
	test.use(native).login("ann");
	test.use(more).ping();
	test.use(till).menu("/").press("pay");
	test.use(mailSteps).read("m1");
	// @ts-expect-error a wrong argument
	test.use(native).login(5);
	// @ts-expect-error no such step
	test.use(more).pong();
	// @ts-expect-error a wrong part
	test.use(till).press("nothing");
	// @ts-expect-error a wrong argument
	test.use(mailSteps).read(1);
};
`;

async function compile(compiler: string, project: string): Promise<string> {
	const tsc = path.join(ROOT_DIR, "node_modules", compiler, "bin/tsc");
	try {
		return (await run(process.execPath, [tsc, "-p", project], { cwd: DIR, timeout: 90_000 })).stdout;
	} catch (error) {
		if (!(error instanceof Error && "stdout" in error)) throw error;
		return String(error.stdout) || error.message;
	}
}

const sources = () => readdirSync(KIT, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));

beforeAll(() => {
	checkBuilt(["core"]);
	// A copy and not a link: a type that the package does not export then has no name for the compiler
	const installed = path.join(DIR, "node_modules/testurio");
	mkdirSync(installed, { recursive: true });
	for (const part of ["package.json", "dist"]) {
		cpSync(path.join(ROOT_DIR, "packages/core", part), path.join(installed, part), { recursive: true });
	}
	cpSync(KIT, path.join(DIR, "kit"), { recursive: true });
	writeFileSync(path.join(DIR, "exported.ts"), EXPORTED);
	writeFileSync(path.join(DIR, "over-http.ts"), OVER_HTTP);
});

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

const OPTIONS = {
	target: "es2024",
	module: "NodeNext",
	strict: true,
	types: ["node"],
	skipLibCheck: true,
	rootDir: ".",
};

/** The errors of a compiler that makes the declarations of `include` into `out` */
function declare(compiler: string, type: string, out: string, include: string[]): Promise<string> {
	writeFileSync(path.join(DIR, "package.json"), JSON.stringify({ name: "kit-author", private: true, type }));
	const compilerOptions = { ...OPTIONS, declaration: true, emitDeclarationOnly: true, outDir: out };
	writeFileSync(path.join(DIR, "tsconfig.json"), JSON.stringify({ compilerOptions, include }));
	return compile(compiler, "tsconfig.json");
}

describe.each(FORMATS)("T-08: declarations of modules, %s", (type) => {
	it.each(COMPILERS)("T-08: every module and withLogin() have declarations with %s", {
		timeout: 200_000,
	}, async (compiler) => {
		const out = `out-${type}-${compiler}`;

		expect(await declare(compiler, type, out, ["kit/**/*.ts", "exported.ts"])).toBe("");

		const emitted = readdirSync(path.join(DIR, out), { recursive: true, encoding: "utf8" });
		for (const source of sources()) {
			expect(emitted).toContain(path.join("kit", source.replace(/\.ts$/, ".d.ts")));
		}
		// No declaration reaches into the files of a package
		for (const file of emitted.filter((name) => name.endsWith(".d.ts"))) {
			const text = readFileSync(path.join(DIR, out, file), "utf8");
			const named = [...text.matchAll(/(?:from |import\()"([^"]+)"/g)].map(([, name]) => name);
			const foreign = named.filter((name) => !/^(testurio|testurio\/extend|zod|node:.+|\.\.?\/.+)$/.test(name));
			expect({ file, foreign }).toEqual({ file, foreign: [] });
			expect(text, file).not.toContain("node_modules");
		}

		writeFileSync(path.join(DIR, out, "consumer.ts"), CONSUMER);
		writeFileSync(
			path.join(DIR, "tsconfig.consumer.json"),
			JSON.stringify({
				compilerOptions: { ...OPTIONS, rootDir: undefined, noEmit: true },
				files: [`${out}/consumer.ts`],
			})
		);
		expect(await compile(compiler, "tsconfig.consumer.json")).toBe("");
	});

	it.each(COMPILERS)("T-08: a project can export components of the kit over HttpProtocol, %s", {
		timeout: 100_000,
	}, async (compiler) => {
		expect(await declare(compiler, type, `http-${type}-${compiler}`, ["over-http.ts"])).toBe("");
	});
});
