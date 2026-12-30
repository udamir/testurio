/**
 * The line of a failure in a component of testurio/extend is that of the test: with a module that is a package with a
 * name of its own, and with one inside the project of the user (pnpm build).
 */

import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkBuilt } from "../helpers/run-vitest";

const run = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(ROOT_DIR, "temp", `extend-module-${process.pid}`);

type Format = "module" | "commonjs";

/** The module, in plain JavaScript */
const BODY = `
const arrival = event("arrival");
const lift = (name) => defineComponent({
	kind: "Lift", name,
	steps: (make) => {
		const steps = {
			go: (floor) => { make.action(String(floor), () => {}); return steps; },
			stick: (floor) => {
				make.action(String(floor), () => { throw moduleError("lift/STUCK", "it does not move"); });
				return steps;
			},
			read: () => make.call("floor", () => 3),
			door: () => ({
				open: () => { make.action("door", () => { throw moduleError("lift/JAMMED", "the door is jammed"); }); },
			}),
			arrive: () => make.action(async ({ emit }) => { await emit(arrival, 1); }),
			onArrival: () => make.on(arrival),
			waitArrival: () => make.wait(arrival),
		};
		return steps;
	},
});
const recorder = (name) => defineComponent({
	kind: "Recorder", name,
	steps: (make) => {
		const calls = new Proxy({ click: () => calls, hover: () => calls }, {
			get: (_, method) => (target) => {
				make.action(target, () => { if (method === "hover") throw new Error("covered"); });
				return calls;
			},
		});
		return calls;
	},
});
class Car {
	constructor(make) { this.make = make; }
	go(floor) { this.make.action(String(floor), () => {}); return this; }
	stick(floor) {
		this.make.action(String(floor), () => { throw moduleError("lift/STUCK", "it does not move"); });
		return this;
	}
}
const car = (name) => defineComponent({ kind: "Car", name, steps: (make) => new Car(make) });
const frozen = (name) => defineComponent({
	kind: "Frozen", name,
	steps: (make) => Object.freeze({
		stick: () => make.action("1", () => { throw moduleError("lift/STUCK", "it does not move"); }),
	}),
});
`;
const NAMES = "lift, recorder, car, frozen";
const moduleText = (format: Format) =>
	format === "module"
		? `import { defineComponent, event, moduleError } from "testurio/extend";\n${BODY}export { ${NAMES} };\n`
		: `const { defineComponent, event, moduleError } = require("testurio/extend");\n${BODY}module.exports = { ${NAMES} };\n`;

/** The test of a user. "at:x" marks the line that the error of the test case x has to name */
const TEST = `
async function main() {
	const found = {};
	for (const [source, made] of Object.entries({ packed, local })) {
		const lift = made.lift("lift");
		const rec = made.recorder("rec");
		const car = made.car("car");
		const frozen = made.frozen("frozen");
		const cases = {
			action: (t) => {
				t.use(lift)
					.go(1)
					.stick(2); // at:action
			},
			value: (t) => {
				t.use(lift)
					.read()
					.assert("two", (floor) => floor === 2); // at:value
			},
			returned: (t) => {
				t.use(lift)
					.door()
					.open(); // at:returned
			},
			hook: (t) => {
				t.use(lift)
					.onArrival()
					.assert("two", (floor) => floor === 2); // at:hook
				t.use(lift).arrive();
			},
			wait: (t) => {
				t.use(lift).waitArrival().timeout(50); // at:wait
			},
			recorder: (t) => {
				t.use(rec)
					.click("a")
					.hover("b"); // at:recorder
			},
			class: (t) => {
				t.use(car)
					.go(1)
					.stick(2); // at:class
			},
			frozen: (t) => {
				t.use(frozen).stick(); // at:frozen
			},
		};
		const scenario = new TestScenario({ name: "s", components: [lift, rec, car, frozen] });
		const { testCases } = await scenario.run(...Object.entries(cases).map(([name, build]) => testCase(name, build)));
		found[source] = Object.fromEntries(testCases.map((one) => [one.name, one.error ?? ""]));
	}
	console.log(JSON.stringify(found));
}
main();
`;
const CASES = ["action", "value", "returned", "hook", "wait", "recorder", "class", "frozen"];

const testText = (format: Format) =>
	format === "module"
		? `import { TestScenario, testCase } from "testurio";\nimport * as packed from "lift-module";\nimport * as local from "./local.mjs";\n${TEST}`
		: `const { TestScenario, testCase } = require("testurio");\nconst packed = require("lift-module");\nconst local = require("./local.cjs");\n${TEST}`;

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

const user = path.join(DIR, "user");

beforeAll(async () => {
	checkBuilt(["core"]);
	mkdirSync(DIR, { recursive: true });
	await runIn(path.join(ROOT_DIR, "packages/core"), "pnpm", "pack", "--pack-destination", DIR);
	const module = path.join(DIR, "lift-module");
	const exports = { ".": { import: "./index.mjs", require: "./index.cjs" } };
	const manifest = { name: "lift-module", version: "1.0.0", exports, peerDependencies: { testurio: "*" } };
	write(module, {
		"package.json": JSON.stringify(manifest),
		"index.mjs": moduleText("module"),
		"index.cjs": moduleText("commonjs"),
	});
	await runIn(module, "pnpm", "pack", "--pack-destination", DIR);
	const archives = readdirSync(DIR).filter((file) => file.endsWith(".tgz"));
	const archiveOf = (start: string) => `file:../${archives.find((file) => file.startsWith(start))}`;
	const dependencies = { testurio: archiveOf("testurio-"), "lift-module": archiveOf("lift-module-") };
	write(user, {
		"package.json": JSON.stringify({ name: "lift-user", private: true, dependencies }),
		"local.mjs": moduleText("module"),
		"local.cjs": moduleText("commonjs"),
		"main.mjs": testText("module"),
		"main.cjs": testText("commonjs"),
	});
	await runIn(user, "pnpm", "install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline");
}, 180_000);

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

describe.each(["main.mjs", "main.cjs"])("T-09: the line of the test, %s", (file) => {
	let found: Record<"packed" | "local", Record<string, string>>;
	beforeAll(async () => {
		found = JSON.parse(await runIn(user, process.execPath, file));
	}, 90_000);

	const lineOf = (name: string) =>
		readFileSync(path.join(user, file), "utf8")
			.split("\n")
			.findIndex((line) => line.endsWith(`// at:${name}`)) + 1;

	it.each(CASES)("T-09: %s", (name) => {
		for (const source of ["packed", "local"] as const) {
			expect(found[source][name], source).toContain(`${file}:${lineOf(name)}:`);
		}
	});
});
