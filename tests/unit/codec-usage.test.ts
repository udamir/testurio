/**
 * Codecs of the user that throw or return something else than a codec does.
 */

import { type Codec, CodecError, JsonCodec, TesturioError } from "testurio";
import { checkCodec, decodeMessage, decodeValue, encodeValue } from "testurio/internal";
import { describe, expect, it } from "vitest";

function codec(parts: { encode?: () => unknown; decode?: () => unknown }): Codec {
	return Object.assign(new JsonCodec(), { name: "mine" }, parts) as Codec;
}

const reasonOf = (run: Promise<unknown>) =>
	run.then(
		() => undefined,
		(error: unknown) => error
	);

describe("codecs of the user", () => {
	it.each<[string, () => unknown, string]>([
		[
			"throws a text",
			() => {
				throw "x";
			},
			"x",
		],
		["returns undefined", () => undefined, "encode() returned undefined, expected a string or Uint8Array"],
		["returns a number", () => 5, "encode() returned 5, expected a string or Uint8Array"],
		["returns a promise of null", async () => null, "encode() returned null, expected a string or Uint8Array"],
	])("T-USE-72: encode %s", async (_, encode, reason) => {
		const error = await reasonOf(encodeValue(codec({ encode }), { a: 1 }, { operation: "ping" }));
		expect(error).toBeInstanceOf(CodecError);
		expect(error).toMatchObject({
			code: "ERR_ENCODE",
			codecName: "mine",
			operation: "encode",
			data: { a: 1 },
			message: expect.stringContaining(`Failed to encode "ping" with mine codec: ${reason}`),
		});
	});

	it("T-USE-72: decode throws", async () => {
		const decode = () => {
			throw new Error("dec");
		};
		const error = await reasonOf(decodeValue(codec({ decode }), "wire"));
		expect(error).toMatchObject({ code: "ERR_DECODE", codecName: "mine", operation: "decode", data: "wire" });
		expect(String(error)).toContain("Failed to decode a message with mine codec: dec");
	});

	it.each([null, 5, {}, { type: 5 }])("T-USE-72: decode returns a promise of %j", async (value) => {
		const error = await reasonOf(decodeMessage(codec({ decode: async () => value }), "wire"));
		expect(error).toMatchObject({ code: "ERR_MESSAGE_ENVELOPE", codecName: "mine", operation: "decode" });
		expect(String(error)).toContain('received a message without a type from codec "mine"');
	});

	it("T-USE-72: a codec without fault works as before", async () => {
		const message = { type: "ping", payload: 1 };
		const wire = await encodeValue(new JsonCodec(), message);
		expect(await decodeMessage(new JsonCodec(), wire)).toEqual(message);
	});

	it.each<[string, unknown, string]>([
		["no decode", { name: "x", wireFormat: "text", encode: () => "" }, "codec.decode"],
		["a wrong wireFormat", Object.assign(new JsonCodec(), { wireFormat: "foo" }), "codec.wireFormat"],
		["no object", "json", "codec"],
	])("T-USE-72: checkCodec() refuses a codec with %s", (_, value, path) => {
		let error: unknown;
		try {
			checkCodec("WebSocketProtocol", "codec", value);
		} catch (reason) {
			error = reason;
		}
		expect(error).toBeInstanceOf(TesturioError);
		expect(error).toMatchObject({ code: "ERR_INVALID_OPTION", details: { owner: "WebSocketProtocol", path } });
	});

	it("T-USE-72: checkCodec() accepts a codec", () => {
		expect(() => checkCodec("WebSocketProtocol", "codec", new JsonCodec())).not.toThrow();
	});
});
