/**
 * Streams with types and schemas that are generated from .proto files: each kind, with and without `oneof`.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TestCase, TestScenario } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compile, OutputDirectory } from "../helpers/cli-output";

const ROUTE_GUIDE = path.resolve(__dirname, "../proto/route_guide.proto");
const FILES = path.resolve(__dirname, "../fixtures/cli/stream-oneofs.proto");
const output = new OutputDirectory("cli-grpc-streams");

const IMPORTS = `import { AsyncClient, AsyncServer, TestScenario, testCase } from "testurio";
import { GrpcStreamProtocol } from "@testurio/protocol-grpc";
const ANY_PORT = { host: "127.0.0.1", port: 0 };`;

/** Both ways that the generated file shows: with the schema, and with the type only */
const WAYS = ["schema", "type"] as const;
type Way = (typeof WAYS)[number];

interface Service {
	proto: string;
	/** Of the generated file, without extension */
	file: string;
	service: string;
	type: string;
	schema: string;
}

const ROUTES: Service = {
	proto: ROUTE_GUIDE,
	file: "route-guide",
	service: "routeguide.RouteGuide",
	type: "RouteGuideStreams",
	schema: "routeGuideStreamsSchema",
};
const FILE_SERVICE: Service = {
	proto: FILES,
	file: "files",
	service: "files.Files",
	type: "Files",
	schema: "filesSchema",
};

/** A module with client, server and a test case, whose steps use `client` and `server` */
function moduleOf({ proto, file, service, type, schema }: Service, method: string, way: Way, steps: string): string {
	const options = `protoPath: ${JSON.stringify(proto)}, serviceName: "${service}", methodName: "${method}"`;
	const protocol =
		way === "schema"
			? `new GrpcStreamProtocol({ ${options}, schema: ${schema}.${method} })`
			: `new GrpcStreamProtocol<${type}["${method}"]>({ ${options} })`;
	return `${IMPORTS}
import { ${way === "schema" ? schema : `type ${type}`} } from "./${file}";
const mock = new AsyncServer("mock", { protocol: ${protocol}, listenAddress: ANY_PORT });
const api = new AsyncClient("api", { protocol: ${protocol}, targetAddress: () => mock.address ?? ANY_PORT });
export const scenario = new TestScenario({ name: "${method}", components: [mock, api], failOnWarnings: true });
export const steps = testCase("${method}", (test) => {
	const [server, client] = [test.use(mock), test.use(api)];
${steps}
});
`;
}

async function run(file: string): Promise<void> {
	const module: { scenario?: unknown; steps?: unknown } = await import(/* @vite-ignore */ pathToFileURL(file).href);
	const { scenario, steps } = module;
	if (!(scenario instanceof TestScenario && steps instanceof TestCase)) throw new Error(`${file} has no test case`);
	const result = await scenario.run(steps);
	expect(result.passed, result.testCases[0]?.error ?? result.error).toBe(true);
}

const POINT = "{ latitude: 1, longitude: 2 }";

const ROUTE_STEPS = {
	ListFeatures: `	server.onMessage("ListFeatures").mockEvent("ListFeatures", () => ({ name: "Tower", location: ${POINT} }));
	client.connect();
	client.sendMessage("ListFeatures", { lo: ${POINT}, hi: ${POINT} });
	client.waitEvent("ListFeatures").assert("is the tower", (feature) => feature.name.startsWith("Tow"));`,
	RecordRoute: `	server.onConnection("link");
	client.connect();
	client.sendMessage("RecordRoute", ${POINT});
	client.disconnect();
	server.waitMessage("RecordRoute").assert("has the point", (point) => point.latitude + point.longitude === 3);
	server.sendEvent("link", "RecordRoute", { point_count: 1, feature_count: 0, distance: 0, elapsed_time: 0 });
	client.waitEvent("RecordRoute").assert("counts", (summary) => summary.point_count.toFixed() === "1");`,
	RouteChat: `	server.onMessage("RouteChat").mockEvent("RouteChat", ({ message }) => ({ message: message.toUpperCase(), location: null }));
	client.connect();
	client.sendMessage("RouteChat", { message: "hi", location: ${POINT} });
	client.waitEvent("RouteChat").assert("is the answer", (note) => note.message.trim() === "HI");`,
};

const FILE_STEPS = {
	Upload: `	server.onConnection("link");
	client.connect();
	client.sendMessage("begin", { trace: "t", begin: { name: "a.txt" } });
	client.sendMessage("chunk", { trace: "t", chunk: { size: 5 } });
	client.disconnect();
	server.waitMessage("begin").assert("has a name", ({ begin }) => begin.name.endsWith(".txt"));
	server.waitMessage("chunk").assert("has a size", ({ chunk }) => chunk.size.toFixed() === "5");
	server.sendEvent("link", "saved", { saved: { name: "a.txt" } });
	client.waitEvent("saved").assert("is saved", ({ saved }) => saved.name.length === 5);`,
	Download: `	server.onMessage("by_id").mockEvent("chunk", ({ by_id }) => ({ chunk: { size: by_id } }));
	client.connect();
	client.sendMessage("by_id", { by_id: 7 });
	client.waitEvent("chunk").assert("has a size", ({ chunk }) => chunk.size.toFixed() === "7");`,
	// The first group that is set gives the name, also when a later one is set too
	Talk: `	server.onMessage("data").mockEvent("data", ({ data, room }) => ({ data: { size: data.size + (room ?? 0) } }));
	server.onMessage("user").mockEvent("joined", ({ user }) => ({ joined: { name: user } }));
	client.connect();
	client.sendMessage("data", { data: { size: 1 }, room: 2 });
	client.waitEvent("data").assert("has both fields", ({ data }) => data.size.toFixed() === "3");
	client.sendMessage("user", { user: "ann" });
	client.waitEvent("joined").assert("is ann", ({ joined }) => joined.name.trim() === "ann");`,
};

const RIGHT = [
	...Object.entries(ROUTE_STEPS).map(([method, steps]) => ({ service: ROUTES, method, steps })),
	...Object.entries(FILE_STEPS).map(([method, steps]) => ({ service: FILE_SERVICE, method, steps })),
].flatMap((one) => WAYS.map((way) => ({ ...one, way, name: `${one.method}-${way}` })));

/** Each line is one mistake */
const WRONG: Array<{ service: Service; method: string; lines: string[] }> = [
	{
		service: ROUTES,
		method: "ListFeatures",
		lines: [
			`client.sendMessage("Rectangle", { lo: null, hi: null });`,
			`client.sendMessage("nonsense", 5);`,
			`client.sendMessage("ListFeatures", { lo: 5 });`,
			`client.waitEvent("Feature");`,
			`client.waitEvent("ListFeatures").assert((feature) => feature.point_count === 1);`,
			`server.onMessage("Rectangle");`,
		],
	},
	{
		service: ROUTES,
		method: "RecordRoute",
		lines: [
			`client.sendMessage("Point", ${POINT});`,
			`client.sendMessage("RecordRoute", { latitude: "1", longitude: 2 });`,
			`client.waitEvent("RouteSummary");`,
			`server.sendEvent("link", "RecordRoute", { point_count: 1 });`,
		],
	},
	{
		service: ROUTES,
		method: "RouteChat",
		lines: [
			`client.sendMessage("RouteNote", { message: "" });`,
			`client.waitEvent("RouteNote");`,
			`client.sendMessage("RouteChat", { message: 1 });`,
		],
	},
	{
		service: FILE_SERVICE,
		method: "Upload",
		lines: [
			`client.sendMessage("Upload", {});`,
			`client.sendMessage("begin", { trace: "t", chunk: { size: 1 } });`,
			`client.waitEvent("begin");`,
		],
	},
	{
		service: FILE_SERVICE,
		method: "Download",
		lines: [`client.sendMessage("Download", {});`, `client.sendMessage("chunk", { chunk: { size: 1 } });`],
	},
	{
		service: FILE_SERVICE,
		method: "Talk",
		lines: [
			`client.sendMessage("data", { data: { size: 1 }, room: "2" });`,
			// The message would have the name "data"
			`client.sendMessage("user", { user: "ann", data: { size: 1 } });`,
		],
	},
];

describe("generated gRPC streams", () => {
	beforeAll(async () => {
		await output.create();
		for (const { proto, file } of [ROUTES, FILE_SERVICE]) await output.generate(proto, `${file}.ts`);
	});
	afterAll(() => output.remove());

	it("T-CLI-20 compiles the right use", async () => {
		const files = await Promise.all(
			RIGHT.map(({ service, method, way, steps, name }) =>
				output.write(`${name}.ts`, moduleOf(service, method, way, steps))
			)
		);
		expect(compile(files)).toEqual([]);
	}, 60_000);

	it.each(RIGHT)("T-CLI-20 runs $method with the $way", async ({ service, method, way, steps, name }) => {
		await run(await output.write(`run-${name}.ts`, moduleOf(service, method, way, steps)));
	});

	it("T-CLI-21 refuses wrong names and payloads", async () => {
		const files: string[] = [];
		const expected: string[] = [];
		for (const { service, method, lines } of WRONG) {
			for (const way of WAYS) {
				const name = `wrong-${method}-${way}.ts`;
				const code = moduleOf(service, method, way, lines.map((line) => `	${line}`).join("\n"));
				files.push(await output.write(name, code));
				const first = code.split("\n").indexOf(`	${lines[0]}`) + 1;
				expected.push(...lines.map((_, index) => `${name}:${first + index}`));
			}
		}
		const found = compile(files).map((error) => error.split(" ")[0]);
		expect([...new Set(found)].sort()).toEqual(expected.sort());
	}, 60_000);

	it("T-CLI-22 shows an example in the generated file that works as it is", async () => {
		const files = await Promise.all(
			[ROUTES, FILE_SERVICE].map(async ({ file, type, schema }) => {
				const text = await readFile(output.file(`${file}.ts`), "utf8");
				const [comment] = text.split(`export interface ${type} {`)[0].match(/\/\*\*(?:(?!\/\*\*)[\s\S])*$/) ?? [""];
				const code = comment
					.split("\n")
					.map((line) => line.replace(/^ \* ?/, ""))
					.filter((line) => /^ {2}/.test(line))
					.join("\n");
				const examples = code
					.split(/(?=^ {2}new )/m)
					.map((example, index) => `export const p${index} = ${example.trim()};`);
				expect(examples).toHaveLength(2);
				return output.write(
					`example-${file}.ts`,
					[
						`import { GrpcStreamProtocol } from "@testurio/protocol-grpc";`,
						`import { ${schema}, type ${type} } from "./${file}";`,
						...examples,
					].join("\n")
				);
			})
		);
		expect(compile(files)).toEqual([]);
	}, 60_000);

	it("T-CLI-23 checks payloads with the generated schema", async () => {
		const steps = `	server.onMessage("RouteChat").mockEvent("RouteChat", () => JSON.parse('{ "message": 5 }'));
	client.connect();
	client.sendMessage("RouteChat", { message: "hi" });
	client.waitEvent("RouteChat");`;
		const file = await output.write("invalid.ts", moduleOf(ROUTES, "RouteChat", "schema", steps));
		await expect(run(file)).rejects.toThrow(/RouteChat/);
	});
});
