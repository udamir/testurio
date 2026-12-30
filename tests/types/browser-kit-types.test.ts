/**
 * withSteps() on a browser, exported from a project with `declaration: true` and used in another file, against the
 * built packages and with three compilers.
 */

import { execFile } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { checkBuilt } from "../helpers/run-vitest";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(ROOT_DIR, "temp", `browser-kit-types-${process.pid}`);

const EXPORTED = `
import { Browser, definePage, role } from "@testurio/browser";
import { type Component, withSteps } from "testurio/extend";

export const login = definePage({
	path: "/login",
	elements: { user: (page) => page.getByLabel("User"), signIn: role("button", { name: "Sign in" }) },
});
const browser = new Browser("ui", { targetAddress: { host: "localhost", port: 3000 } });
export const user = withSteps(browser, (steps) => ({
	logIn(name: string) {
		return steps.page(login).open().fill("user", name).click("signIn");
	},
}));
export const twice = withSteps(user, (steps) => ({ anna: () => steps.logIn("anna") }));

interface CanLogIn {
	logIn: (name: string) => unknown;
}
export const withBob = <C extends Component<CanLogIn>>(component: C) =>
	withSteps(component, (steps) => ({ bob: () => void steps.logIn("bob") }));
export const third = withBob(user);
`;

const CONSUMER = `
import { type TestCaseBuilder, TestScenario } from "testurio";
import { login, third, twice, user } from "./exported.js";

new TestScenario({ name: "s", components: [user] });
export const uses = (t: TestCaseBuilder) => {
	t.use(user).logIn("anna").click("signIn");
	t.use(user).page(login).open();
	t.use(user).run("title", ({ page }) => page.title()).assert("a text", (title) => title.length > 0);
	t.use(twice).anna().fill("user", "x");
	t.use(third).bob();
	t.use(third).page(login).open();
	// @ts-expect-error a wrong argument
	t.use(user).logIn(5);
	// @ts-expect-error no such element
	t.use(user).logIn("anna").click("signOut");
	// @ts-expect-error no such step
	t.use(user).anna();
	// @ts-expect-error a title is a text
	t.use(user).run("title", ({ page }) => page.title()).assert("a text", (title) => title.toFixed(1) === "");
};
`;

beforeAll(() => {
	checkBuilt(["core", "browser"]);
	mkdirSync(path.join(DIR, "node_modules/@testurio"), { recursive: true });
	// Copies and not links: a type that a package does not export then has no name for the compiler
	for (const [name, folder] of Object.entries({ testurio: "core", "@testurio/browser": "browser" })) {
		for (const part of ["package.json", "dist"]) {
			cpSync(path.join(ROOT_DIR, "packages", folder, part), path.join(DIR, "node_modules", name, part), {
				recursive: true,
			});
		}
	}
	symlinkSync(path.join(ROOT_DIR, "node_modules/playwright"), path.join(DIR, "node_modules/playwright"), "junction");
	writeFileSync(path.join(DIR, "package.json"), JSON.stringify({ name: "shop-tests", private: true, type: "module" }));
	writeFileSync(path.join(DIR, "exported.ts"), EXPORTED);
	mkdirSync(path.join(DIR, "consumer"));
	writeFileSync(path.join(DIR, "consumer/uses.ts"), CONSUMER);
});
afterAll(() => rmSync(DIR, { recursive: true, force: true }));

async function compile(compiler: string, name: string, project: object): Promise<string> {
	const file = path.join(DIR, name);
	writeFileSync(file, JSON.stringify(project));
	const tsc = path.join(ROOT_DIR, "node_modules", compiler, "bin/tsc");
	const result = promisify(execFile)(process.execPath, [tsc, "-p", file, "--pretty", "false"], { cwd: DIR });
	return result.then(
		({ stdout }) => stdout,
		(error) => String(error.stdout) || error.message
	);
}

const options = { target: "es2024", module: "NodeNext", strict: true, types: ["node"], skipLibCheck: true };

it.each(["typescript-5", "typescript-6", "typescript"])("%s", { timeout: 60_000 }, async (compiler) => {
	const declarations = await compile(compiler, `${compiler}.json`, {
		compilerOptions: { ...options, rootDir: ".", declaration: true, emitDeclarationOnly: true, outDir: compiler },
		files: ["exported.ts"],
	});
	expect(declarations).toBe("");
	cpSync(path.join(DIR, "consumer/uses.ts"), path.join(DIR, compiler, "uses.ts"));
	// An unused @ts-expect-error is an error too
	const uses = await compile(compiler, `${compiler}-uses.json`, {
		compilerOptions: { ...options, noEmit: true },
		files: [`${compiler}/uses.ts`],
	});
	expect(uses).toBe("");
});
