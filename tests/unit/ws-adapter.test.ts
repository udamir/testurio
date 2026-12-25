/**
 * Adapters and options of the WebSocket protocol, without components.
 */

import { readFileSync } from "node:fs";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { type Codec, CodecError, type DisconnectReason, type Message } from "testurio";
import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { WsClientAdapter } from "../../packages/protocol-ws/src/ws.adapters";
import { connectAdapter, newConnection, openSocket, record, startWsServer } from "../helpers/ws-peers";

const news = (n: number, text = ""): Message => ({ type: "news", payload: { n, text } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("what arrives before the handlers are set", () => {
	it("T-WS-03: is delivered once and in order", async () => {
		const port = await startWsServer((socket) => {
			socket.send(JSON.stringify(news(1)));
			socket.send("no JSON");
			socket.send(JSON.stringify(news(2)));
			socket.close(4001, "bye");
		});
		const adapter = await connectAdapter(port);
		await wait(50);

		const { seen, ended } = record(adapter);
		expect(await ended).toEqual({ code: 4001, message: "bye" });
		expect(seen).toEqual([news(1), expect.any(CodecError), news(2), { end: { code: 4001, message: "bye" } }]);
	});

	it("T-WS-03: is delivered also when the connection has broken", async () => {
		const port = await startWsServer((socket) => {
			socket.send(JSON.stringify(news(1)), () => socket.terminate());
		});
		const adapter = await connectAdapter(port);
		await wait(50);

		const { seen, ended } = record(adapter);
		const reason = await ended;
		expect(reason).toMatchObject({ code: 1006, error: { name: "TransportError", code: "ERR_CONNECTION_CLOSED" } });
		expect(seen).toEqual([news(1), { end: reason }]);
	});

	it("T-WS-03: every handler gets its part, whenever it is set", async () => {
		const port = await startWsServer((socket) => {
			socket.send(JSON.stringify(news(1)));
			socket.close();
		});
		const adapter = await connectAdapter(port);
		const messages: Message[] = [];
		adapter.onMessage((message) => messages.push(message));
		await vi.waitFor(() => expect(adapter.isConnected).toBe(false));
		await wait(20);

		const onClose = vi.fn();
		adapter.onClose(onClose);
		expect(messages).toEqual([news(1)]);
		expect(onClose.mock.calls).toEqual([[{}]]);
	});

	it("T-WS-03: stays with the sender, so that memory does not grow", async () => {
		const count = 60;
		let sender: WebSocket | undefined;
		const port = await startWsServer((socket) => {
			sender = socket;
			for (let n = 0; n < count; n++) socket.send(JSON.stringify(news(n, "x".repeat(500_000))));
		});
		const adapter = await connectAdapter(port, { maxLength: 1_000_000 });
		await wait(100);
		// What the two sockets hold is far less than half of it
		expect(sender?.bufferedAmount).toBeGreaterThan(15_000_000);

		const { seen } = record(adapter);
		await vi.waitFor(() => expect(seen).toHaveLength(count), 5000);
		expect(seen.map((message) => (message as Message<{ n: number }>).payload.n)).toEqual([...Array(count).keys()]);
		await adapter.close();
	});
});

describe("codecs", () => {
	/** A codec that needs `delay(n)` ms for the message n, or answers at once */
	const slow = (delay?: (n: number) => number): Codec => ({
		name: "slow",
		wireFormat: "text",
		encode: (message) => JSON.stringify(message),
		decode: ((wire: string) => {
			const message = JSON.parse(wire) as Message<{ n: number }>;
			return delay ? wait(delay(message.payload.n)).then(() => message) : message;
		}) as Codec["decode"],
	});

	it("T-WS-10: a synchronous one passes a message on in the tick in which it arrives", async () => {
		const port = await startWsServer(() => {});
		const socket = await openSocket(port);
		const { seen } = record(new WsClientAdapter(socket, "id", { codec: slow() }));

		socket.emit("message", Buffer.from(JSON.stringify(news(1))), false);
		expect(seen).toEqual([news(1)]);
	});

	it("T-WS-10: an asynchronous one does not change the order", async () => {
		const port = await startWsServer((socket) => {
			for (const n of [1, 2, 3]) socket.send(JSON.stringify(news(n)));
			socket.close();
		});
		const adapter = await connectAdapter(port, { codec: slow((n) => (n === 1 ? 60 : 5)) });
		const { seen, ended } = record(adapter);
		await ended;
		expect(seen).toEqual([news(1), news(2), news(3), { end: {} }]);
	});

	it("T-WS-10: an error of an asynchronous one keeps its place, too", async () => {
		const failing: Codec = {
			...slow(),
			decode: async (wire) => {
				const message = JSON.parse(String(wire));
				await wait(message.payload.n === 1 ? 40 : 1);
				if (message.payload.n < 3) throw "unreadable";
				return message;
			},
		};
		const port = await startWsServer((socket) => {
			for (const n of [1, 2, 3]) socket.send(JSON.stringify(news(n)));
			socket.close();
		});
		const { seen, ended } = record(await connectAdapter(port, { codec: failing }));
		await ended;
		const error = expect.objectContaining({ code: "ERR_DECODE", message: expect.stringContaining("unreadable") });
		expect(seen).toEqual([error, error, news(3), { end: {} }]);
	});
});

describe("encoding", () => {
	const encoding = (encode: () => unknown): Codec => ({
		name: "odd",
		wireFormat: "text",
		encode: encode as Codec["encode"],
		decode: (wire) => JSON.parse(String(wire)),
	});

	it.each<[string, () => unknown, string]>([
		[
			"throws",
			() => {
				throw "no";
			},
			"no",
		],
		["returns nothing", () => undefined, "encode() returned undefined"],
		[
			"rejects",
			async () => {
				throw new Error("later");
			},
			"later",
		],
		["resolves with a number", async () => 5, "encode() returned 5"],
	])("T-USE-72: a codec that %s", async (_, encode, text) => {
		const { client } = await newConnection({ codec: encoding(encode) });
		const error = await client.send(news(1)).catch((thrown) => thrown);
		expect(error).toMatchObject({ name: "CodecError", code: "ERR_ENCODE", details: { operation: "news" } });
		expect(error.message).toContain(text);
	});

	it("T-WS-10: a synchronous codec has run when send() returns", async () => {
		const { client, accepted } = await newConnection();
		const { seen } = record(accepted);
		const payload = { n: 1 };
		const sent = client.send({ type: "news", payload });
		payload.n = 2;
		await sent;
		await vi.waitFor(() => expect(seen).toEqual([{ type: "news", payload: { n: 1 } }]));
	});
});

describe("close()", () => {
	it.each<[string, DisconnectReason, string]>([
		["code 999", { code: 999 }, "reason.code"],
		["code 1005", { code: 1005 }, "reason.code"],
		["code 1006", { code: 1006 }, "reason.code"],
		["code 5000", { code: 5000 }, "reason.code"],
		["a text of 200 bytes", { code: 4000, message: "x".repeat(200) }, "reason.message"],
		["a text of 62 characters with 124 bytes", { message: "é".repeat(62) }, "reason.message"],
	])("T-WS-07: refuses %s", async (_, reason, argument) => {
		const { accepted } = await newConnection();
		const error = await accepted.close(reason).catch((thrown) => thrown);
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_ARGUMENT", details: { argument } });
		expect(error.message).toContain(`argument "${argument}" must be`);
		expect(accepted.isConnected).toBe(true);
	});

	it.each<[string, DisconnectReason, DisconnectReason]>([
		["no reason", {}, {}],
		["code and text", { code: 4001, message: "x".repeat(123) }, { code: 4001, message: "x".repeat(123) }],
		["a code of the standard", { code: 1012 }, { code: 1012 }],
		["only a text", { message: "bye" }, { code: 1000, message: "bye" }],
		["an error", { error: new Error("é".repeat(80)) }, { code: 1011, message: "é".repeat(61) }],
	])("T-WS-06: tells the other side %s", async (_, reason, expected) => {
		const { client, accepted } = await newConnection();
		const [own, other] = [record(accepted), record(client)];
		await accepted.close(reason);
		expect(accepted.isConnected).toBe(false);
		expect(await other.ended).toEqual(expected);
		expect(await own.ended).toEqual(expected);
		await Promise.all([accepted.close(), client.close()]);
		await wait(20);
		expect([own.seen, other.seen]).toEqual([[{ end: expected }], [{ end: expected }]]);
	});

	it("T-WS-06: a broken connection of a backend breaks at the client as well", async () => {
		const { client, accepted } = await newConnection();
		const { ended } = record(client);
		await accepted.close({ code: 1006, error: new Error("broken") });
		expect(await ended).toMatchObject({ code: 1006, error: { message: expect.stringContaining("(1006)") } });
	});

	it("send() after the end is refused", async () => {
		const { client } = await newConnection();
		await client.close();
		await expect(client.send(news(1))).rejects.toMatchObject({ code: "ERR_NOT_CONNECTED" });
	});
});

describe("options", () => {
	const refusal = (options: object) => {
		try {
			Reflect.construct(WebSocketProtocol, [options]);
		} catch (error) {
			return error;
		}
		return undefined;
	};

	it.each<[string, object, string]>([
		["maxLength: -1", { maxLength: -1 }, "maxLength"],
		["timeout: NaN", { timeout: Number.NaN }, "timeout"],
		["protocols: 5", { protocols: 5 }, "protocols"],
		["protocols with an empty name", { protocols: ["a", ""] }, "protocols"],
		["codec without decode()", { codec: { name: "c", wireFormat: "text", encode: String } }, "codec.decode"],
		["an unknown option", { maxPayload: 1 }, "maxPayload"],
	])("T-USE-36: refuses %s", (_, options, path) => {
		expect(refusal(options)).toMatchObject({
			name: "UsageError",
			code: "ERR_INVALID_OPTION",
			details: { owner: "WebSocketProtocol", path },
		});
	});

	it("T-USE-36: accepts all options", () => {
		const options = { maxLength: 0, timeout: 0, protocols: ["a", "b"], schema: { clientMessages: {} } };
		expect(refusal(options)).toBeUndefined();
	});
});

it("T-WS-11: ws has the native mask and the fixes of its advisories", () => {
	const file = new URL("../../packages/protocol-ws/package.json", import.meta.url);
	const [, major, minor, patch] =
		/^\^(\d+)\.(\d+)\.(\d+)$/.exec(JSON.parse(readFileSync(file, "utf8")).dependencies.ws) ?? [];
	expect(Number(major)).toBe(8);
	expect(Number(minor) * 1000 + Number(patch)).toBeGreaterThanOrEqual(23_004);
});
