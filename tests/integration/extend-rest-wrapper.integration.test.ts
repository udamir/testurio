/**
 * A module of testurio/extend over the API of a mail service, against a real HTTP server: what a failed integration
 * says, and that the key of the service is in no result.
 */

import { createServer } from "node:http";
import { inspect } from "node:util";
import { type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { listen } from "../helpers/http-peers";
import { readable } from "../helpers/readable";
import { mailService } from "../kit/mail";
import { mailClient } from "../kit/mail-client";

const KEY = "sk-live-51Hc9x";
const AT =
	/At: test case "one", step \d+\/\d+ (send|read)\("[^"]+"\), MailService "mail", tests\/integration\/extend-rest-wrapper\.integration\.test\.ts:\d+:\d+/;

/** The mail service: its port, with a server that ends with the test */
const service = () =>
	listen(
		createServer((request, response) => {
			if (request.headers["x-api-key"] !== KEY) {
				response.writeHead(401).end("{}");
				return;
			}
			response.writeHead(200, { "content-type": "application/json" });
			if (request.url === "/mails/odd") response.end(JSON.stringify({ identifier: "odd" }));
			else if (request.url === "/mails/slow") response.end(JSON.stringify({ id: "slow", status: "queued" }));
			else response.end(JSON.stringify({ id: "m1", status: request.method === "POST" ? "queued" : "delivered" }));
		})
	);

const newMail = (port: number, key: string) => mailService("mail", { url: () => `http://127.0.0.1:${port}`, key });
const stepsOf = (test: TestCaseBuilder, mail: ReturnType<typeof newMail>) => test.use(mail);

async function one(key: string, body: (mail: ReturnType<typeof stepsOf>) => void) {
	const mail = newMail(await service(), key);
	const scenario = new TestScenario({ name: "s", components: [mail] });
	const { testCases } = await scenario.run(testCase("one", (test) => body(stepsOf(test, mail))));
	return testCases[0];
}

const DRAFT = { to: "ann@example.com", subject: "Hello" };
const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const shownOf = (result: unknown) =>
	inspect(result, { depth: 20, showHidden: true, maxStringLength: null }) + JSON.stringify(result);

describe("T-32: a wrapper over the API of a mail service", () => {
	it("T-32: a mail is sent and delivered", async () => {
		const result = await one(KEY, (mail) => {
			mail.send(DRAFT).assert("queued", ({ status }) => status === "queued");
			mail.read("m1").retry(({ status }) => status !== "delivered", { timeout: 1000, interval: 10 });
		});

		expect(textOf(result.error)).toBe("");
		expect(result.status).toBe("passed");
		expect(shownOf(result)).not.toContain(KEY);
	});

	it("T-32: a wrong key: the code of the module, what was refused and the line, without the key", async () => {
		const result = await one("sk-wrong-key", (mail) => {
			mail.send(DRAFT);
		});

		expect(result.status).not.toBe("passed");
		expect(result.failure?.code).toBe("mail/REFUSED");
		expect(textOf(result.error)).toContain("answers 401 to /mails");
		expect(textOf(result.error)).toMatch(AT);
		expect(shownOf(result)).not.toContain("sk-wrong-key");
	});

	it("T-32: an answer of another form: what is wrong and the line", async () => {
		const result = await one(KEY, (mail) => {
			mail.read("odd");
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(textOf(result.error)).toContain("not a mail: it needs an id and a status");
		expect(textOf(result.error)).toMatch(AT);
		expect(shownOf(result)).not.toContain(KEY);
	});

	it("T-32: a mail that is never delivered: the last state and the line", async () => {
		const result = await one(KEY, (mail) => {
			mail.read("slow").retry(({ status }) => status !== "delivered", { timeout: 200, interval: 20 });
		});

		expect(result.failure?.code).toBe("ERR_RETRY_TIMEOUT");
		expect(textOf(result.error)).toContain("queued");
		expect(textOf(result.error)).toMatch(AT);
		expect(shownOf(result)).not.toContain(KEY);
	});
});

const AT_CLIENT =
	/At: test case "one", step \d+\/\d+ \w+\("[^"]+"\), Client "mail", tests\/integration\/extend-rest-wrapper\.integration\.test\.ts:\d+:\d+/;

const newClient = (port: number, key: string) => mailClient("mail", () => ({ host: "127.0.0.1", port }), key);
const clientStepsOf = (test: TestCaseBuilder, mail: ReturnType<typeof newClient>) => test.use(mail);

async function oneOfClient(key: string, body: (mail: ReturnType<typeof clientStepsOf>) => void) {
	const mail = newClient(await service(), key);
	const scenario = new TestScenario({ name: "s", components: [mail] });
	const { testCases } = await scenario.run(testCase("one", (test) => body(clientStepsOf(test, mail))));
	return testCases[0];
}

describe("T-32: the same wrapper as steps of a Client", () => {
	it("T-32: a mail is sent and delivered, by steps of a Client", async () => {
		const result = await oneOfClient(KEY, (mail) => {
			mail.send(DRAFT).assert("queued", ({ body }) => body.status === "queued");
			mail
				.waitDelivered("m1", { timeout: 1000, interval: 10 })
				.onResponse()
				.assert(({ body }) => body.status === "delivered");
		});

		expect(textOf(result.error)).toBe("");
		expect(result.status).toBe("passed");
		expect(shownOf(result)).not.toContain(KEY);
	});

	it("T-32: a wrong key, by steps of a Client: the code, what came and the line, without the key", async () => {
		const result = await oneOfClient("sk-wrong-key", (mail) => {
			mail.send(DRAFT);
		});

		expect(result.status).not.toBe("passed");
		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(textOf(result.error)).toContain("401");
		expect(textOf(result.error)).toMatch(AT_CLIENT);
		expect(shownOf(result)).not.toContain("sk-wrong-key");
	});

	it("T-32: an answer of another form, by steps of a Client: what is wrong and the line", async () => {
		const result = await oneOfClient(KEY, (mail) => {
			mail.read("odd");
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(textOf(result.error)).toContain("body.id: Invalid input: expected string, received undefined");
		expect(textOf(result.error)).toMatch(AT_CLIENT);
		expect(shownOf(result)).not.toContain(KEY);
	});

	it("T-32: a mail that is never delivered, by steps of a Client: the last answer and the line", async () => {
		const result = await oneOfClient(KEY, (mail) => {
			mail.waitDelivered("slow", { timeout: 200, interval: 20 });
		});

		expect(result.failure?.code).toBe("ERR_RETRY_TIMEOUT");
		// The last answer is cut before its body, so the state "queued" is not asked for
		expect(textOf(result.error)).toMatch(/Retry exhausted after \d+ms/);
		expect(textOf(result.error)).toContain('Client.request("read")');
		expect(textOf(result.error)).toMatch(AT_CLIENT);
		expect(shownOf(result)).not.toContain(KEY);
	});
});
