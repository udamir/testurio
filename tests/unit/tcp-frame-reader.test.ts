/**
 * Framing of the TCP protocol: the reader of a stream, and the options that choose the framing.
 */

import { type FramingConfig, frameMessage, TcpProtocol, writeLength } from "@testurio/protocol-tcp";
import type { Codec } from "testurio";
import { describe, expect, it } from "vitest";
import { FrameReader } from "../../packages/protocol-tcp/src/framing";

type LengthField = 1 | 2 | 4 | 8;

const binaryCodec: Codec<Uint8Array> = {
	name: "bytes",
	wireFormat: "binary",
	encode: () => new Uint8Array([1]),
	decode: <T>() => ({ type: "a", payload: null }) as T,
};

/** The same numbers for the same seed (mulberry32) */
function randomOf(seed: number): (limit: number) => number {
	let state = seed;
	return (limit) => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
	};
}

/** The messages of a complete stream, read in one piece and without the reader */
function readAtOnce(
	stream: Buffer,
	{ lengthFieldLength, delimiter }: FramingConfig
): { frames: Buffer[]; rest: Buffer } {
	const frames: Buffer[] = [];
	let rest = stream;
	const cut = (start: number, end: number, next: number) => {
		frames.push(rest.subarray(start, end));
		rest = rest.subarray(next);
	};
	if (lengthFieldLength === 0) {
		const mark = Buffer.from(delimiter);
		for (let at = rest.indexOf(mark); at >= 0; at = rest.indexOf(mark)) cut(0, at, at + mark.length);
		return { frames, rest };
	}
	while (rest.length >= lengthFieldLength) {
		const end = lengthFieldLength + rest.readUIntBE(Math.max(0, lengthFieldLength - 6), Math.min(6, lengthFieldLength));
		if (rest.length < end) break;
		cut(lengthFieldLength, end, end);
	}
	return { frames, rest };
}

const FRAMINGS: Array<Pick<FramingConfig, "lengthFieldLength" | "delimiter">> = [
	{ lengthFieldLength: 0, delimiter: "\n" },
	{ lengthFieldLength: 0, delimiter: "a\r\n" },
	{ lengthFieldLength: 1, delimiter: "" },
	{ lengthFieldLength: 2, delimiter: "" },
	{ lengthFieldLength: 4, delimiter: "" },
	{ lengthFieldLength: 8, delimiter: "" },
];

describe("FrameReader", () => {
	it("T-TCP-09: gives the same messages for every way in which the stream is cut into chunks", () => {
		for (let seed = 1; seed <= 2000; seed++) {
			const random = randomOf(seed);
			const framing = FRAMINGS[random(FRAMINGS.length)];
			const config: FramingConfig = { ...framing, encoding: framing.lengthFieldLength ? "binary" : "utf-8" };
			// Few different bytes, so that parts of a delimiter are frequent
			const text = (length: number) => Buffer.from(Array.from({ length }, () => "ab\r\n"[random(4)]).join(""));
			const parts = Array.from({ length: random(12) }, () => {
				const payload = text(random(60));
				if (framing.lengthFieldLength > 0) return frameMessage(payload, framing.lengthFieldLength);
				return Buffer.concat([payload, Buffer.from(framing.delimiter)]);
			});
			const stream = Buffer.concat([...parts, text(random(8))]);

			const reader = new FrameReader(config);
			const frames: Array<string | Uint8Array> = [];
			for (let at = 0; at < stream.length; ) {
				const end = at + 1 + random(seed % 3 === 0 ? 1 : 40);
				const { messages, error } = reader.push(stream.subarray(at, end));
				expect(error).toBeUndefined();
				frames.push(...messages);
				at = end;
			}

			const expected = readAtOnce(stream, config);
			const read = frames.map((frame) => Buffer.from(frame).toString("latin1"));
			expect(read, `seed ${seed}`).toEqual(expected.frames.map((frame) => frame.toString("latin1")));
			expect(reader.rest.equals(expected.rest), `rest of seed ${seed}`).toBe(true);
			expect(reader.end() === undefined).toBe(expected.rest.length === 0);
		}
	});

	it("tells what is missing at the end of the stream", () => {
		const read = (config: Partial<FramingConfig>, ...bytes: number[]) => {
			const reader = new FrameReader({ lengthFieldLength: 0, delimiter: "\n", encoding: "utf-8", ...config });
			reader.push(Buffer.from(bytes));
			return reader.end();
		};

		expect(read({})).toBeUndefined();
		expect(read({}, 97, 98)).toEqual({ received: 2 });
		expect(read({ lengthFieldLength: 4 }, 0, 0)).toEqual({ received: 2 });
		expect(read({ lengthFieldLength: 4 }, 0, 0, 0, 9, 97)).toEqual({ received: 1, expected: 9 });
	});

	it.each([
		["delimiter", { lengthFieldLength: 0, delimiter: "\r\n" }, Buffer.from("ok\r\n12345678901\r\nlate\r\n"), 11],
		[
			"length",
			{ lengthFieldLength: 2, delimiter: "" },
			Buffer.concat([frameMessage(Buffer.from("ok"), 2), writeLength(11, 2)]),
			11,
		],
	] as const)("a message above maxLength ends the stream, %s framing", (_, framing, stream, size) => {
		const reader = new FrameReader({ ...framing, encoding: "utf-8", maxLength: 10 });

		const { messages, error } = reader.push(stream);

		expect(messages).toEqual(["ok"]);
		expect(error).toMatchObject({
			code: "ERR_FRAME_TOO_LARGE",
			details: { size, limit: 10, limitName: "maxLength", direction: "received" },
		});
	});

	it("a message with exactly maxLength bytes arrives, also when its delimiter comes later", () => {
		const reader = new FrameReader({ lengthFieldLength: 0, delimiter: "\r\n", encoding: "utf-8", maxLength: 10 });

		expect(reader.push(Buffer.from("1234567890\r"))).toEqual({ messages: [] });
		expect(reader.push(Buffer.from("\n"))).toEqual({ messages: ["1234567890"] });
	});
});

describe("options of TcpProtocol", () => {
	const refused = (options: object) => {
		try {
			return new TcpProtocol(options);
		} catch (error) {
			return error;
		}
	};

	it.each([
		["a binary codec without lengthFieldLength", { codec: binaryCodec }, "lengthFieldLength", "bytes"],
		["a binary codec with 0", { codec: binaryCodec, lengthFieldLength: 0 }, "lengthFieldLength", "bytes"],
		["both framings", { delimiter: "\n", lengthFieldLength: 4 }, "delimiter", "lengthFieldLength"],
	])("T-TCP-07: %s", (_, options, path, expected) => {
		expect(refused(options)).toMatchObject({
			code: "ERR_INVALID_OPTION",
			details: { owner: "TcpProtocol", path, expected: expect.stringContaining(expected) },
		});
	});

	it.each([
		["lengthFieldLength", 3],
		["delimiter", ""],
		["maxLength", -1],
		["maxLength", Number.NaN],
		["maxLength", 1.5],
		["timeout", -1],
		["tls", {}],
		["serverName", ""],
		["insecureSkipVerify", "yes"],
		["codec", {}],
		["schema", "messages.proto"],
		["lenghtFieldLength", 4],
	])("T-USE-35: %s: %s", (path, value) => {
		const code = path === "schema" ? "ERR_INVALID_SCHEMA" : "ERR_INVALID_OPTION";
		expect(refused({ [path]: value })).toMatchObject({
			code,
			details: { owner: "TcpProtocol", path: expect.stringMatching(new RegExp(`^${path}`)) },
		});
	});

	it("T-USE-35: 0 means no limit, and right options are accepted", () => {
		const codec = binaryCodec;
		for (const lengthFieldLength of [1, 2, 4, 8] satisfies LengthField[]) {
			expect(refused({ codec, lengthFieldLength, maxLength: 0, timeout: 0 })).toBeInstanceOf(TcpProtocol);
		}
		expect(refused({ delimiter: "\r\n", lengthFieldLength: 0 })).toBeInstanceOf(TcpProtocol);

		const reader = new FrameReader({ lengthFieldLength: 0, delimiter: "\n", encoding: "utf-8", maxLength: 0 });
		expect(reader.push(Buffer.alloc(200_000, "a")).error).toBeUndefined();
	});
});
