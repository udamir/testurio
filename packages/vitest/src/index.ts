/**
 * Test cases of testurio as tests of Vitest.
 *
 * @example
 * ```typescript
 * import { scenarioTest } from "@testurio/vitest";
 * import { Client, HttpProtocol } from "testurio";
 * import { describe } from "vitest";
 *
 * interface UserApi {
 *   getUser: {
 *     request: { method: "GET"; path: "/users/{id}" };
 *     response: { code: 200; body: { id: number } };
 *   };
 * }
 *
 * describe("Users", () => {
 *   const api = new Client("api", {
 *     protocol: new HttpProtocol<UserApi>(),
 *     targetAddress: { host: "localhost", port: 3000 },
 *   });
 *   const test = scenarioTest({ components: [api] });
 *
 *   test("Get user", (t) => {
 *     t.use(api).request("getUser", { method: "GET", path: "/users/1" });
 *     t.use(api).onResponse("getUser").assert("has the id", (response) => response.body.id === 1);
 *   });
 * });
 * ```
 */

export {
	type DescribeFunction,
	type ScenarioTest,
	type ScenarioTestConfig,
	scenarioTest,
	type TestFunction,
} from "./scenario-test";
export { type ScenarioTestsOptions, scenarioTests, type TestCaseList } from "./scenario-tests";
export type { DescribeOptions, StepDeclaration, SyncResult } from "./types";
