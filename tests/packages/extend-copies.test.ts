/**
 * A module of testurio/extend that has installed its own copy of testurio, as an ES module and as CommonJS
 * (pnpm build). Its components of the kit run in the testurio of the test. A component of testurio brings its own
 * code, so it has to be of the same version.
 */

import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkBuilt } from "../helpers/run-vitest";

const run = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(ROOT_DIR, "temp", `extend-copies-${process.pid}`);

type Format = "module" | "commonjs";

/** The module, in plain JavaScript. `made` changes what its copy of testurio has written into a component */
const BODY = `
const arrival = event("arrival");
const lift = (name, made) => {
	const component = defineComponent({
		kind: "Lift", name,
		steps: (make) => ({
			call: (floor) => make.action(String(floor), async ({ emit }) => { await emit(arrival, floor); }),
			onArrival: () => make.on(arrival),
			waitArrival: () => make.wait(arrival),
			stick: () => make.action("7", () => { throw moduleError("lift/STUCK", "it does not move"); }),
			wrong: () => make.action("8", () => { throw new AssertionFailedError("not the floor"); }),
		}),
	});
	Object.assign(component["~testurio"], made);
	return component;
};
const client = (name, targetAddress, made) => {
	const component = new Client(name, { protocol: new HttpProtocol(), targetAddress });
	Object.assign(component["~testurio"], made);
	return component;
};
const withLogin = (component) => withSteps(component, (steps) => ({
	login: (user) => {
		steps.request("login", { method: "POST", path: "/login", body: { user } });
		return steps.onResponse("login");
	},
}));
`;
const NAMES = "lift, client, withLogin, AssertionFailedError";
const moduleText = (format: Format) =>
	format === "module"
		? `import { AssertionFailedError, Client, HttpProtocol } from "testurio";\nimport { defineComponent, event, moduleError, withSteps } from "testurio/extend";\n${BODY}export { ${NAMES} };\n`
		: `const { AssertionFailedError, Client, HttpProtocol } = require("testurio");\nconst { defineComponent, event, moduleError, withSteps } = require("testurio/extend");\n${BODY}module.exports = { ${NAMES} };\n`;

/** The test of a user. "at:x" marks the line that the error of the test case x has to name */
const TEST = `
const LOGIN = { method: "POST", path: "/login" };
const answer = (request) => ({ code: 200, body: { token: request.body.user } });

async function refusal(components, use) {
	try {
		const scenario = new TestScenario({ name: "s", components });
		const { testCases } = await scenario.run(testCase("refused", (t) => { if (use) t.use(use); }));
		const [one] = testCases;
		return { code: one.failure?.code, message: one.error ?? "", status: one.status };
	} catch (error) {
		return { code: error.code, message: error.message, status: "thrown" };
	}
}

async function main() {
	const server = new Server("users", { protocol: new HttpProtocol(), listenAddress: { host: "localhost", port: 0 } });
	const address = () => server.address;
	const lift = there.lift("lift");
	const newer = there.lift("newer", { version: "0.99.0" });
	const own = there.client("own", address);
	const api = there.withLogin(own);
	const mine = there.withLogin(new Client("mine", { protocol: new HttpProtocol(), targetAddress: address }));
	const twice = withSteps(lift, (steps) => ({ both: () => { steps.call(1); steps.call(2); } }));

	const cases = {
		ok: (t) => {
			t.use(lift).onArrival().assert("five", (floor) => floor === 5);
			t.use(lift).call(5);
			t.use(lift).waitArrival().timeout(500);
		},
		stuck: (t) => {
			t.use(lift).stick(); // at:stuck
		},
		wrong: (t) => {
			t.use(lift).wrong(); // at:wrong
		},
		check: (t) => {
			t.use(lift).onArrival().assert("two", (floor) => floor === 2); // at:check
			t.use(lift).call(5);
		},
		added: (t) => {
			t.use(twice).both();
		},
		newer: (t) => {
			t.use(newer).call(1);
		},
		login: (t) => {
			t.use(server).onRequest("login", LOGIN).mockResponse(answer);
			t.use(api).login("ann").assert("ann", ({ body }) => body.token === "ann");
			t.use(mine).login("bob").assert("bob", ({ body }) => body.token === "bob");
		},
		failedLogin: (t) => {
			t.use(server).onRequest("login", LOGIN).mockResponse(answer);
			t.use(api).login("ann").assert("bob", ({ body }) => body.token === "bob"); // at:failedLogin
		},
		invalid: (t) => {
			t.use(server).onRequest("login", LOGIN).mockResponse(answer);
			const schema = { parse: () => { throw new Error("not an answer"); } };
			t.use(api).login("ann").validate(schema); // at:invalid
		},
	};
	const scenario = new TestScenario({ name: "s", components: [server, lift, newer, own, mine] });
	// One after another, because they share the server
	const { testCases } = await scenario.run(Object.entries(cases).map(([name, build]) => testCase(name, build)));

	const old = { version: "0.0.1" };
	// A refused component is not started, or starts without a connection
	const nowhere = { host: "localhost", port: 1 };
	const next = { contract: 2 };
	const refused = {
		listedContract: await refusal([there.lift("lift", next)]),
		usedContract: await refusal([], there.lift("lift", next)),
		addedContract: await refusal([], withSteps(there.lift("lift", next), () => ({}))),
		listedVersion: await refusal([there.client("api", nowhere, old)]),
		usedVersion: await refusal([], there.client("api", nowhere, old)),
		theirSteps: await refusal([], there.withLogin(there.client("api", nowhere, old))),
		mySteps: await refusal([], withSteps(there.client("api", nowhere, old), () => ({}))),
	};
	const found = {
		isOtherCopy: there.AssertionFailedError !== AssertionFailedError,
		cases: Object.fromEntries(testCases.map((one) => [one.name, {
			status: one.status,
			code: one.failure?.code,
			error: one.error ?? "",
			warnings: one.warnings.map(({ code }) => code),
		}])),
		refused,
	};
	console.log(JSON.stringify(found));
}
main();
`;

const IMPORTS = "AssertionFailedError, Client, HttpProtocol, Server, TestScenario, testCase";
const testText = (format: Format) =>
	format === "module"
		? `import { ${IMPORTS} } from "testurio";\nimport { withSteps } from "testurio/extend";\nimport * as there from "lift-module";\n${TEST}`
		: `const { ${IMPORTS} } = require("testurio");\nconst { withSteps } = require("testurio/extend");\nconst there = require("lift-module");\n${TEST}`;

async function runIn(cwd: string, command: string, ...args: string[]): Promise<string> {
	try {
		return (await run(command, args, { cwd, timeout: 60_000 })).stdout;
	} catch (error) {
		if (!(error instanceof Error && "stdout" in error && "stderr" in error)) throw error;
		throw new Error(`${command} ${args.join(" ")} failed:\n${error.stdout}\n${error.stderr}`);
	}
}

/** Writes the files into a folder */
function write(dir: string, files: Record<string, string>): void {
	mkdirSync(dir, { recursive: true });
	for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
}

const install = (dir: string) =>
	runIn(dir, "pnpm", "install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline");

const user = path.join(DIR, "user");

beforeAll(async () => {
	checkBuilt(["core"]);
	mkdirSync(DIR, { recursive: true });
	await runIn(path.join(ROOT_DIR, "packages/core"), "pnpm", "pack", "--pack-destination", DIR);
	const testurio = `file:../${readdirSync(DIR).find((file) => file.endsWith(".tgz"))}`;
	// Each of the two folders installs for itself, so each has a copy of testurio
	const module = path.join(DIR, "lift-module");
	const exports = { ".": { import: "./index.mjs", require: "./index.cjs" } };
	const manifest = { name: "lift-module", version: "1.0.0", exports, dependencies: { testurio } };
	write(module, {
		"package.json": JSON.stringify(manifest),
		"index.mjs": moduleText("module"),
		"index.cjs": moduleText("commonjs"),
	});
	await install(module);
	const dependencies = { testurio, "lift-module": "link:../lift-module" };
	write(user, {
		"package.json": JSON.stringify({ name: "lift-user", private: true, dependencies }),
		"main.mjs": testText("module"),
		"main.cjs": testText("commonjs"),
	});
	await install(user);
}, 180_000);

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

interface Found {
	isOtherCopy: boolean;
	cases: Record<string, { status: string; code?: string; error: string; warnings: string[] }>;
	refused: Record<string, { code?: string; message: string; status: string }>;
}

describe.each(["main.mjs", "main.cjs"])("T-15: a module with its own copy of testurio, %s", (file) => {
	let found: Found;
	beforeAll(async () => {
		found = JSON.parse(await runIn(user, process.execPath, file));
	}, 90_000);

	/** The place in the test that the error of the test case `name` has to give */
	const at = (name: string) => {
		const lines = readFileSync(path.join(user, file), "utf8").split("\n");
		return `${file}:${lines.findIndex((line) => line.endsWith(`// at:${name}`)) + 1}:`;
	};
	const statusOf = (name: string) => found.cases[name]?.status;

	it("T-15: the two copies are not the same", () => {
		expect(found.isOtherCopy).toBe(true);
	});

	it("T-15: a component of the module runs, also with added steps and from another version", () => {
		for (const name of ["ok", "added", "newer"]) {
			expect(found.cases[name], name).toMatchObject({ status: "passed", error: "", warnings: [] });
		}
	});

	it("T-15: an error of the module has its code and the line of the test", () => {
		expect(found.cases.stuck).toMatchObject({ status: "broken", code: "lift/STUCK" });
		expect(found.cases.stuck?.error).toContain(at("stuck"));
	});

	it("T-15: a check that fails in the other copy, or for its component, stays failed", () => {
		for (const name of ["wrong", "check"]) {
			expect(statusOf(name), name).toBe("failed");
			expect(found.cases[name]?.error, name).toContain(at(name));
		}
	});

	it("T-15: withSteps() on a Client of the other copy of the same version runs, with the line of the test", () => {
		expect(found.cases.login).toMatchObject({ status: "passed", error: "" });
		for (const name of ["failedLogin", "invalid"]) {
			expect(statusOf(name), name).toBe("failed");
			expect(found.cases[name]?.error, name).toContain(at(name));
		}
	});

	it.each([
		["listed in components", "listedContract"],
		["given to use()", "usedContract"],
		["with added steps", "addedContract"],
	])("T-15: a component with contract 2, %s, is refused with one clear error", (_, name) => {
		const refused = found.refused[name];

		expect(refused?.code).toBe("ERR_MODULE_CONTRACT");
		expect(refused?.message).toContain('Lift "lift" was made for another version of testurio:');
		expect(refused?.message).toContain("Fix: install a version of the module for this testurio.");
	});

	it.each([
		["listed in components", "listedVersion"],
		["given to use()", "usedVersion"],
		["with the steps of the module", "theirSteps"],
		["with steps that the test adds", "mySteps"],
	])("T-15: a Client of another version of testurio, %s, is refused", (_, name) => {
		const refused = found.refused[name];

		expect(refused?.code).toBe("ERR_OTHER_COPY");
		expect(refused?.message).toContain('Client "api"');
		expect(refused?.message).toContain("0.0.1");
	});
});
