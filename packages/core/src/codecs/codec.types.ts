/**
 * Codec Types
 *
 * Defines interfaces for data encoding/decoding.
 * Codecs convert between data objects and wire formats.
 * Used by both protocol adapters and MQ adapters.
 */

/**
 * Wire format type - indicates the encoded data format
 */
export type WireFormat = "text" | "binary";

/**
 * Codec interface for data serialization/deserialization.
 *
 * Codecs are used by adapters to convert between data objects and wire formats.
 * Works with any data type - protocol messages, MQ payloads, etc.
 *
 * @template W - Wire format type (string for text, Uint8Array for binary)
 *
 * @example Text codec (JSON)
 * ```typescript
 * const jsonCodec: Codec<string> = {
 *   name: "json",
 *   wireFormat: "text",
 *   encode: (data) => JSON.stringify(data),
 *   decode: (wire) => JSON.parse(wire),
 * };
 * ```
 *
 * @example Binary codec (MessagePack)
 * ```typescript
 * const msgpackCodec: Codec<Uint8Array> = {
 *   name: "msgpack",
 *   wireFormat: "binary",
 *   encode: (data) => msgpack.encode(data),
 *   decode: (wire) => msgpack.decode(wire),
 * };
 * ```
 */
export interface Codec<W extends string | Uint8Array = string | Uint8Array> {
	/**
	 * Human-readable codec name for error messages and debugging.
	 * @example "json", "msgpack", "protobuf"
	 */
	readonly name: string;

	/**
	 * Wire format indicator.
	 * - "text": Codec produces/consumes strings
	 * - "binary": Codec produces/consumes Uint8Array
	 *
	 * Used by adapters for transport optimization (e.g., WebSocket frame type).
	 */
	readonly wireFormat: WireFormat;

	/**
	 * Encode application data into wire form.
	 *
	 * @param data - Application data to encode.
	 * @param key  - Optional dispatch key. Adapters that own a routable
	 *               identifier for the payload pass it here so codecs can
	 *               dispatch internally (e.g. ProtobufCodec → message type).
	 *               Concrete meaning is adapter-defined:
	 *               - MQ adapters set it to the **concrete** topic name
	 *                 (never a subscription pattern or glob mask).
	 *               - HTTP adapters (future) set it to the operationId.
	 *               - WS / TCP adapters typically leave it undefined.
	 *               Codecs that don't dispatch ignore it.
	 * @returns Encoded data (string or Uint8Array) or Promise thereof
	 * @throws CodecError if encoding fails
	 */
	encode(data: unknown, key?: string): W | Promise<W>;

	/**
	 * Decode wire form into application data.
	 *
	 * Accepts both `string` and `Uint8Array` regardless of the codec's declared
	 * `wireFormat`. Adapters pass raw transport bytes; the codec is responsible
	 * for any normalization (e.g. UTF-8 decoding a `Uint8Array` for a text codec).
	 *
	 * The result has no type, because the bytes may come from another program. A schema gives it one.
	 *
	 * @param wire - The wire format data to decode (string or bytes)
	 * @param key  - Optional dispatch key (see `encode`).
	 * @returns Decoded data or Promise thereof
	 * @throws CodecError if decoding fails
	 */
	decode(wire: string | Uint8Array, key?: string): unknown;
}

export { CodecError, type CodecOperation } from "../errors/testurio-error";
