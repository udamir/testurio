/** Components that another version of testurio has made: which ones are refused, and that nothing has started by then */

import { Client, HttpProtocol, scenario, testCase } from "testurio";
import { defineComponent, withSteps } from "testurio/extend";
import { expect, it } from "vitest";

interface Started {
	started: string[];
}
const box = (name: string, { started }: Started) =>
	defineComponent({
		kind: "Box",
		name,
		start: () => started.push(name),
		steps: (make) => ({ go: () => make.action(() => {}) }),
	});
const native = () => new Client("api", { protocol: new HttpProtocol(), targetAddress: { host: "localhost", port: 1 } });

/** The component as another version has made it */
function madeBy<C extends { readonly "~testurio": object }>(component: C, change: object): C {
	const part = { ...component["~testurio"], ...change };
	return new Proxy(component, { get: (target, key) => (key === "~testurio" ? part : Reflect.get(target, key)) });
}
const CONTRACT = [
	'Box "box" was made for another version of testurio: by 0.12.0 with contract 2, this is ',
	" with contract 1.\n  Fix: install a version of the module for this testurio.",
];
const newer = { contract: 2, version: "0.12.0" };

function refusalOf(act: () => unknown): string {
	try {
		act();
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	return "nothing";
}

it("scenario() refuses a listed one of another contract, before anything starts", () => {
	const log = { started: [] };
	const text = refusalOf(() =>
		scenario({ name: "s", components: [box("other", log), madeBy(box("box", log), newer)] })
	);

	for (const part of CONTRACT) expect(text).toContain(part);
	expect(log.started).toEqual([]);
});

it("scenario() refuses a built-in one of another version, also with more steps", () => {
	const old = () => madeBy(native(), { version: "0.0.1" });
	const text =
		/^Client "api" comes from testurio 0\.0\.1, but testurio \S+ runs this scenario\.\n {2}Fix: install one version of testurio, or let the module take the component as an argument\./;

	expect(refusalOf(() => scenario({ name: "s", components: [old()] }))).toMatch(text);
	const more = withSteps(old(), () => ({}));
	expect(refusalOf(() => scenario({ name: "s", components: [more] }))).toMatch(text);
});

it("use() refuses one that is not listed, and does not start it", async () => {
	const log = { started: [] };
	const run = scenario({ name: "s", components: [box("other", log)] }).run(
		testCase("one", (test) => {
			test.use(madeBy(box("box", log), newer));
		})
	);
	const text = await run.then(({ testCases }) => String(testCases[0]?.error), String);

	for (const part of CONTRACT) expect(text).toContain(part);
	expect(log.started).toEqual(["other"]);
});

it("a component of the kit of another version with the same contract runs", async () => {
	const log = { started: [] as string[] };
	const other = madeBy(box("box", log), { version: "0.99.0" });
	const run = await scenario({ name: "s", components: [other] }).run(
		testCase("one", (test) => {
			test.use(other).go();
		})
	);

	expect(run).toMatchObject({ passed: true, warnings: [] });
	expect(log.started).toEqual(["box"]);
});
