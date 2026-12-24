/**
 * Every specification in the test folders gives a file that compiles.
 */

import { existsSync, globSync } from "node:fs";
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
	"fixtures/cli/edge.yaml",
	"fixtures/cli/hostile.proto",
	"fixtures/cli/hostile.yaml",
	"fixtures/cli/names-a.proto",
	"fixtures/cli/names-b.proto",
	"fixtures/cli/openapi-31.yaml",
	"fixtures/cli/operation-ids.yaml",
	"fixtures/cli/recursive.proto",
	"fixtures/cli/recursive.yaml",
	"fixtures/cli/responses.yaml",
	"fixtures/cli/routes.yaml",
	"fixtures/cli/slashes.yaml",
	"fixtures/cli/runtime-types.proto",
	"fixtures/cli/shared-oneofs.proto",
	"fixtures/no-operation-ids.yaml",
	"fixtures/petstore-split/openapi.yaml",
	"fixtures/petstore.yaml",
	"proto/grpc-greeter-v1.proto",
	"proto/grpc-greeter-v2.proto",
	"proto/grpc-shapes.proto",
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
	"proto/mq-events.proto",
];

describe("Compiled output", () => {
	beforeAll(() => output.create());
	afterAll(() => output.remove());

	it("T-CLI-10 knows every specification", () => {
		const found = globSync("{fixtures,proto}/**/*.{yaml,yml,json,proto}", { cwd: TESTS_DIR });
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
});
