/**
 * Secrets inside of bytes: no text that is made of them may show one, neither as text nor as hex.
 */

import { stripVTControlCharacters } from "node:util";
import { ProtobufCodec } from "@testurio/codec-protobuf";
import { AllureReporter } from "@testurio/reporter-allure";
import { type CodecError, expect as check, JsonReporter, type TestResult } from "testurio";
import { describeValue, plainValue, redactPair, redactValue, safeStringify, toTestStepResult } from "testurio/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderDiff } from "../../packages/core/src/components/base/expect/diff";
import { readable } from "../helpers/readable";

const HIDDEN = "***";
const OTHER = "*** (other value)";
const ALL = { maxBytes: Number.POSITIVE_INFINITY };

afterEach(() => vi.restoreAllMocks());

const hex = (text: string) => Buffer.from(text, "latin1").toString("hex");
const hexOf = (bytes: Uint8Array): string => JSON.parse(safeStringify(bytes, ALL)).hex;
const diffOf = (expected: unknown, actual: unknown) => stripVTControlCharacters(renderDiff(expected, actual));

/** Each hides "s3cret", with the text around it */
const PLACES: [string, string][] = [
	["password=", "&page=1"],
	['{"password":"', '","id":1}'],
	['{\\"token\\":\\"', '\\",\\"id\\":1}'],
	["postgres://me:", "@db/users"],
	["GET / HTTP/1.1\r\nAuthorization: Bearer ", "\r\nHost: a\r\n"],
	['--b\r\nContent-Disposition: form-data; name="password"\r\nContent-Type: text/plain\r\n\r\n', "\r\n--b--"],
	["-----BEGIN PRIVATE KEY-----\n", "\n-----END PRIVATE KEY-----"],
];

describe("hex of bytes", () => {
	it.each(PLACES)("T-124: hides a secret after %j", (before, after) => {
		const bytes = Buffer.from(`${before}s3cret${after}`);
		for (const value of [bytes, new Uint8Array(bytes), { a: [bytes] }, new Map([["a", bytes]]), new Set([bytes])]) {
			const text = safeStringify(value, ALL);
			expect(text).toContain(HIDDEN);
			expect(readable(text)).not.toContain("s3cret");
			expect(readable(describeValue(value))).not.toContain("s3cret");
		}
		expect(JSON.parse(safeStringify(bytes, ALL))).toMatchObject({ __type: "Buffer", length: bytes.length });
		expect(JSON.parse(safeStringify(new Uint8Array(bytes), ALL)).__type).toBe("Uint8Array");
		expect(bytes.toString()).toContain("s3cret");
	});

	it("T-FC-46: forms cost a time that grows with their length only", () => {
		const header = 'Content-Disposition: form-data; name="password"';
		const odd = [`${header}\r\n`, "form-data; ", `${header} `, `${header}\r\na: b\r\n`, `${header}\r\n\r\nx\r\n`];
		for (const part of odd) {
			const start = performance.now();
			redactValue(part.repeat(Math.round(1_000_000 / part.length)));
			expect(performance.now() - start, JSON.stringify(part)).toBeLessThan(1000);
		}
	});

	it.each(PLACES)("T-125: shows no part of a secret after %j that the limit cuts", (before, after) => {
		// No part of it is a part of the text around it
		const secret = "QZXJ".repeat(5);
		for (let start = 60; start <= 125; start++) {
			const value = Buffer.from(`${" ".repeat(Math.max(0, start - before.length))}${before}${secret}${after}`);
			expect(readable(hexOf(value)), `from byte ${start}`).not.toMatch(/[QZXJ]{2}/);
		}
		const long = Buffer.from(`${before}${"QZXJ".repeat(1500)}${after}`);
		expect(readable(hexOf(long))).not.toMatch(/[QZXJ]{2}/);
	});

	it("T-126: keeps all other bytes, also when they are no UTF-8", () => {
		const before = "\xFF\x00\xC3(\xA0 ";
		const after = "\x80\xFE*";
		const bytes = Buffer.from(`${before}{"token":"s3cret"}${after}`, "latin1");
		expect(hexOf(bytes)).toBe(`${hex(`${before}{"token":"`)}${HIDDEN}${hex(`"}${after}`)}`);
		const all = Uint8Array.from({ length: 256 }, (_, index) => index);
		expect(hexOf(all)).toBe(Buffer.from(all.subarray(0, 100)).toString("hex"));
		expect(hexOf(all.subarray(150))).toBe(Buffer.from(all.subarray(150, 250)).toString("hex"));
		expect(hexOf(Buffer.from("password=***"))).toBe(hex("password=***"));
	});

	it("T-126: a letter of UTF-8 does not end a secret", () => {
		// The second byte of "à" is a space in latin1
		for (const text of ["password=pàs3cret", "http://me:pàs3cret@host"]) {
			expect(readable(hexOf(Buffer.from(text)))).not.toContain("s3cret");
			expect(String(redactValue(Buffer.from(text)))).not.toContain("s3cret");
		}
		expect(plainValue(Buffer.from("à password=x"))).toEqual(Buffer.from("à password=*"));
	});

	it("T-127: hides bytes in a field with a secret name", () => {
		const value = { password: Buffer.from("s3cret"), id: 1 };
		class Login {
			password = Buffer.from("s3cret");
			note = "x".repeat(80);
		}
		for (const one of [value, new Login()]) {
			expect(JSON.parse(safeStringify(one, ALL)).password).toBe(HIDDEN);
			expect(readable(diffOf(one, 1))).not.toContain("s3cret");
			expect(readable(diffOf({ a: one }, { a: undefined }))).not.toContain("s3cret");
		}
	});
});

describe("difference of bytes", () => {
	it.each(PLACES)("T-128: marks another secret after %j", (before, after) => {
		const [expected, actual] = ["s3cret", "0ther-1"].map((secret) => Buffer.from(before + secret + after));
		for (const pair of [
			[expected, actual],
			[new Uint8Array(expected), new Uint8Array(actual)],
			[{ a: expected }, { a: actual }],
			[[expected], [actual]],
			[new Map([["a", expected]]), new Map([["a", actual]])],
		]) {
			const diff = diffOf(pair[0], pair[1]);
			expect(diff).toContain(`"difference": "${OTHER} from byte `);
			expect(readable(diff)).not.toMatch(/s3cret|0ther/);
			// What Vitest compares
			const { expected: first, actual: second } = redactPair(pair[0], pair[1]);
			expect(safeStringify(first, ALL)).not.toContain(OTHER);
			expect(safeStringify(second, ALL)).toContain(OTHER);
			expect(readable(safeStringify([first, second], ALL))).not.toMatch(/s3cret|0ther/);
		}
	});

	it("T-128: compares the hex, not each byte", () => {
		const diff = diffOf(Buffer.from("password=s3cret&a=1"), Buffer.from("password=s3cret&a=2"));
		const [first, second] = ["1", "2"].map((a) => `"hex": "${hex("password=")}${HIDDEN}${hex(`&a=${a}`)}"`);
		expect(diff).toContain(first);
		expect(diff).toContain(second);
		expect(diff).toContain('"difference": "from byte 18"');
		expect(diff).not.toContain(OTHER);
		expect(diffOf({ a: Buffer.from("x"), b: 1 }, { a: Buffer.from("x"), b: 2 })).toContain("a: (equal)");
	});

	it("T-129: two values never look equal", () => {
		const text = `${"x".repeat(200)}{"password":"s3cret"}`;
		const start = Buffer.from(text);
		const others: [Uint8Array, string][] = [
			[Buffer.from(text.replace("s3cret", "0ther!")), `${OTHER} from byte 213`],
			[Buffer.from(text.replace("s3cret", "0ther-1")), `${OTHER} from byte 213`],
			[Buffer.from(`${text}y`), "from byte 221"],
			[Buffer.from(text.replace(/x{2}\{/, "xy{")), "from byte 199"],
			[start.subarray(0, 150), "from byte 150"],
		];
		for (const [actual, difference] of others) {
			expect(diffOf(start, actual)).toContain(`"difference": "${difference}"`);
			expect(diffOf({ a: start }, { a: actual })).toContain(`"difference": "${difference}"`);
			expect(redactPair(start, actual).actual).toMatchObject({ difference });
		}
		// Not compared one by one
		const [first, second] = [new Set([start]), new Set([others[0][0]])];
		expect(diffOf(first, second)).toContain("(differs in a part that is not shown)");
		// The same bytes, another class
		const { expected, actual } = redactPair(start, new Uint8Array(start));
		expect(expected).toMatchObject({ __type: "Buffer" });
		expect(actual).toMatchObject({ __type: "Uint8Array" });
		expect(actual).not.toHaveProperty("difference");
	});

	it("T-129: fields with a secret name are marked in objects of a class too", () => {
		class Login {
			constructor(readonly password: Uint8Array | string) {}
		}
		for (const secrets of [["s3cret", "0ther"].map((text) => Buffer.from(text)), ["s3cret", "0ther"]]) {
			const diff = diffOf(new Login(secrets[0]), new Login(secrets[1]));
			expect(diff).toContain(`- password: "${HIDDEN}"`);
			expect(diff).toContain(`+ password: "${OTHER}"`);
			expect(readable(diff)).not.toMatch(/s3cret|0ther/);
		}
	});

	it("T-129: the message of a failed check shows it", () => {
		const [wanted, given] = ["s3cret", "0ther!"].map((secret) => Buffer.from(`{"password":"${secret}"}`));
		let message = "";
		try {
			check({ data: given, id: 1 }).toEqual({ data: wanted, id: 1 });
		} catch (error) {
			message = String(error);
		}
		expect(message).toContain(OTHER);
		expect(readable(message)).not.toMatch(/s3cret|0ther/);
		// Without a diff
		expect(() => check(given).toBe(wanted)).toThrow(`"difference": "${OTHER} from byte 13"`);
	});
});

describe("bytes for reporters", () => {
	const SECRET = Buffer.from('\xFFuser=ann password=s3cret-1 {"token":"s3cret-2"}', "latin1");

	it("T-130: a copy has `*` for each byte of a secret, and the original stays", () => {
		for (const [copyOf, value] of [
			[redactValue, SECRET],
			[plainValue, SECRET],
			[redactValue, new Uint8Array(SECRET)],
			[plainValue, new Uint8Array(SECRET)],
		] as const) {
			const copy = copyOf(value);
			expect(copy).toEqual(value.constructor === Uint8Array ? new Uint8Array(HIDDEN_COPY) : HIDDEN_COPY);
			expect(copyOf({ a: value, b: value })).toEqual({ a: copy, b: copy });
			expect(structuredClone(copy)).toHaveLength(value.length);
		}
		expect(SECRET.toString("latin1")).toContain("s3cret-1");
		const harmless = Buffer.from([1, 2, 255]);
		expect(redactValue(harmless)).toBe(harmless);
		expect(plainValue(harmless)).not.toBe(harmless);
	});
	const HIDDEN_COPY = Buffer.from('\xFFuser=ann password=******** {"token":"********"}', "latin1");

	it("T-130: reports of JSON and Allure show none", () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const [expected, actual] = [Buffer.from("token=s3cret"), Buffer.from("token=0ther!")];
		const assertions = [{ passed: false, expected, actual }];
		const step = toTestStepResult(
			{
				step: {
					id: "1",
					type: "request",
					handlers: [],
					metadata: { request: SECRET, message: { a: SECRET }, assertions },
				},
				passed: true,
				duration: 1,
				startTime: 1,
				endTime: 2,
			} as unknown as Parameters<typeof toTestStepResult>[0],
			0
		);
		const testCase = { name: "t", passed: true, duration: 1, startTime: 1, endTime: 2, steps: [step], warnings: [] };
		const json = new JsonReporter();
		json.onComplete({ name: "s", passed: true, testCases: [testCase] } as unknown as TestResult);
		expect(readable(json.getOutput())).not.toMatch(/s3cret|0ther/);
		expect(json.getOutput()).toContain(OTHER);

		const files: string[] = [];
		const allure = new AllureReporter({ includePayloads: true });
		const writeAttachment = (_: string, content: Buffer) => String(files.push(content.toString("latin1")));
		allure.setWriter({ writeAttachment, writeTestResult() {}, writeContainer() {}, writeEnvironment() {} } as never);
		allure.onTestCaseComplete(testCase as never);
		expect(files).toHaveLength(2);
		expect(readable(files.join("\n"))).not.toContain("s3cret");
		expect(files[0]).toContain("\xFFuser=ann password=");
	});

	it("T-131: a failed decode shows none", () => {
		const codec = new ProtobufCodec({
			proto: "tests/proto/mq-events.proto",
			bindings: [{ match: "orders.v1", type: "testurio.mq.OrderEvent" }],
		});
		let data: unknown;
		try {
			codec.decode(Buffer.from("token=s3cret-value"), "unknown");
		} catch (error) {
			data = (error as CodecError).data;
		}
		expect(data).toBe(`<Uint8Array len=18 0x${hex("token=")}${HIDDEN}…>`);
	});
});

it("T-132: large values take no time where only their start is shown, and a difference is found in a moment", () => {
	const large = Buffer.alloc(10 * 1024 * 1024, '{"id":1,"password":"s3cret"}\n');
	const other = Buffer.from(large);
	other[large.length - 3] ^= 1;
	const time = (run: () => unknown) => {
		const start = performance.now();
		run();
		return performance.now() - start;
	};
	expect(time(() => safeStringify({ a: large }, ALL))).toBeLessThan(50);
	expect(time(() => describeValue(large))).toBeLessThan(50);
	// 14 s with a line for each byte
	expect(time(() => diffOf(large, other))).toBeLessThan(5000);
});
