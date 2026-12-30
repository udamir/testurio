/**
 * Every specification in the test folders gives a file that compiles.
 */

import { existsSync, globSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compile, OutputDirectory } from "../helpers/cli-output";

const TESTS_DIR = path.resolve(__dirname, "..");
const output = new OutputDirectory("cli-compile");

const SPECIFICATIONS = [
	"fixtures/chat-service.proto",
	"fixtures/cli/circular/api.yaml",
	"fixtures/cli/circular/first.proto",
	"fixtures/cli/circular/second.proto",
	"fixtures/cli/defaults.yaml",
	"fixtures/cli/edge.yaml",
	"fixtures/cli/hostile.proto",
	"fixtures/cli/hostile.yaml",
	"fixtures/cli/names-a.proto",
	"fixtures/cli/names-b.proto",
	"fixtures/cli/openapi-31.yaml",
	"fixtures/cli/operation-ids.yaml",
	"fixtures/cli/recursive-defaults.yaml",
	"fixtures/cli/recursive-forms.yaml",
	"fixtures/cli/recursive.proto",
	"fixtures/cli/recursive.yaml",
	"fixtures/cli/responses.yaml",
	"fixtures/cli/routes.yaml",
	"fixtures/cli/slashes.yaml",
	"fixtures/cli/runtime-types.proto",
	"fixtures/cli/shared-oneofs.proto",
	"fixtures/cli/stream-oneofs.proto",
	"fixtures/no-operation-ids.yaml",
	"fixtures/petstore-split/openapi.yaml",
	"fixtures/petstore.yaml",
	"proto/grpc-greeter-v1.proto",
	"proto/grpc-greeter-v2.proto",
	"proto/grpc-shapes.proto",
	"proto/route_guide.proto",
	"proto/test-service.proto",
];

/** Files without an operation: parts of other files, broken on purpose, or without a service. */
const NOT_GENERATED = [
	"fixtures/cli/circular/models.yaml",
	"fixtures/openapi-invalid/bad-ref.yaml",
	"fixtures/openapi-invalid/broken.json",
	"fixtures/openapi-invalid/broken.yaml",
	"fixtures/openapi-invalid/missing-description.yaml",
	"fixtures/openapi-invalid/multi-error.yaml",
	"fixtures/petstore-split/models.yaml",
	"fixtures/proto/broken.proto",
	"fixtures/proto/missing-import.proto",
	"fixtures/vitest/reports/users.scenario.yaml",
	"proto/mq-events.proto",
];

describe("Compiled output", () => {
	beforeAll(() => output.create());
	afterAll(() => output.remove());

	it("T-CLI-10 knows every specification", () => {
		// The folder "packages" has projects for the tests of the packages, with a package.json and a tsconfig.json.
		const found = globSync("{fixtures,proto}/**/*.{yaml,yml,json,proto}", {
			cwd: TESTS_DIR,
			exclude: ["fixtures/packages/**"],
		});
		expect(found.sort()).toEqual([...SPECIFICATIONS, ...NOT_GENERATED].sort());
	});

	it("T-CLI-10 compiles the output of every specification", async () => {
		const files: string[] = [];
		for (const specification of SPECIFICATIONS) {
			files.push(
				await output.generate(path.join(TESTS_DIR, specification), `${specification.replaceAll("/", "-")}.ts`)
			);
		}
		expect(files.filter((file) => !existsSync(file))).toEqual([]);
		expect(compile(files)).toEqual([]);
	}, 60_000);

	it("compiles without the operations map", async () => {
		const file = await output.generate(path.join(TESTS_DIR, "fixtures/petstore.yaml"), "without-map.ts", {
			openapi: { operationsMap: false },
		});
		expect(compile([file])).toEqual([]);
		expect(await readFile(file, "utf8")).not.toContain("operations");
	}, 60_000);

	it("gives a gRPC service type that fits the protocol", async () => {
		await output.generate(path.join(TESTS_DIR, "proto/test-service.proto"), "service.ts");
		const file = await output.write(
			"service-usage.ts",
			`import { Client, testCase } from "testurio";
import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import type { TestService } from "./service";
const client = new Client("api", {
	protocol: new GrpcUnaryProtocol<TestService>({ protoPath: "service.proto" }),
	targetAddress: { host: "localhost", port: 1 },
});
testCase("types", (test) => {
	test.use(client).request("GetUser", { payload: { user_id: 1 } }).onResponse().assert((res) => res.payload?.name === "");
});
`
		);
		expect(compile([file])).toEqual([]);
	}, 60_000);
});
