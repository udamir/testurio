/**
 * TCP Protocol (v2)
 *
 * Implements async bidirectional messaging over TCP.
 *
 * v2 Design:
 * - Protocol handles transport only (sockets, framing, encoding)
 * - Connection wrappers handle handler registration and matching
 * - Components handle hooks, sessions, and business logic
 *
 * @template S - Service definition type with clientMessages/serverMessages
 */

import type {
	AsyncSchemaInput,
	ClientProtocolConfig,
	IAsyncClientAdapter,
	IAsyncProtocol,
	IAsyncServerAdapter,
	InferAsyncMessages,
	MessageService,
	ServerProtocolConfig,
} from "testurio";
import { BaseAsyncProtocol } from "testurio";
import {
	checkBoolean,
	checkCodec,
	checkDuration,
	checkOptions,
	checkSchemaMap,
	invalidOption,
	type OptionCheck,
	type OptionRules,
} from "testurio/internal";
import { TcpClientAdapter, TcpServerAdapter } from "./tcp.adapters";
import type { TcpConnectionContext, TcpProtocolOptions, TcpServiceDefinition } from "./types";

const OWNER = "TcpProtocol";

const checkText: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string" || value === "") throw invalidOption(owner, path, "a text that is not empty", value);
};

const LENGTHS: readonly unknown[] = [0, 1, 2, 4, 8];

const OPTION_RULES: OptionRules = {
	schema: (owner, path, value) => checkSchemaMap(owner, path, value, "async"),
	timeout: checkDuration,
	delimiter: checkText,
	lengthFieldLength: (owner, path, value) => {
		if (!LENGTHS.includes(value)) throw invalidOption(owner, path, "0, 1, 2, 4 or 8", value);
	},
	maxLength: (owner, path, value) => {
		if (Number.isInteger(value) && Number(value) >= 0) return;
		throw invalidOption(owner, path, "a whole number of bytes, 0 for no limit", value);
	},
	tls: checkBoolean,
	serverName: checkText,
	insecureSkipVerify: checkBoolean,
	codec: checkCodec,
};

function checkFraming({ codec, delimiter, lengthFieldLength }: TcpProtocolOptions<unknown>): void {
	if (lengthFieldLength) {
		if (delimiter === undefined) return;
		throw invalidOption(OWNER, "delimiter", "no delimiter together with lengthFieldLength", delimiter);
	}
	if (codec?.wireFormat !== "binary") return;
	// A delimiter may be part of the bytes
	const expected = `1, 2, 4 or 8 for the binary codec "${codec.name}"`;
	const hint = "set lengthFieldLength: 4 on both sides.";
	throw invalidOption(OWNER, "lengthFieldLength", expected, lengthFieldLength, hint);
}

/**
 * Resolve TCP protocol type from generic parameter.
 *
 * Three cases:
 * 1. S = never → TcpServiceDefinition (loose mode with index signatures)
 * 2. S = AsyncSchemaInput → InferAsyncMessages<S> (schema inference)
 * 3. S = explicit type with clientMessages/serverMessages → S as-is (backward compat)
 */
type ResolveTcpType<S> = [S] extends [never]
	? TcpServiceDefinition
	: S extends AsyncSchemaInput
		? InferAsyncMessages<S>
		: S extends MessageService
			? S
			: never;

/**
 * TCP Protocol
 *
 * Provides TCP client and server functionality for testing.
 * Uses real TCP servers and sockets for actual network communication.
 *
 * @template S - Schema input, explicit service type, or never (loose mode)
 *
 * @example
 * ```typescript
 * interface MyTcpService {
 *   clientMessages: {
 *     OrderRequest: { orderId: string; quantity: number };
 *   };
 *   serverMessages: {
 *     OrderResponse: { orderId: string; status: string };
 *   };
 * }
 *
 * const protocol = new TcpProtocol<MyTcpService>();
 * ```
 */
export class TcpProtocol<S extends MessageService | AsyncSchemaInput = never>
	extends BaseAsyncProtocol<ResolveTcpType<S>, unknown, TcpConnectionContext>
	implements IAsyncProtocol<ResolveTcpType<S>, unknown, TcpConnectionContext>
{
	readonly type = "tcp";
	readonly noPathHint = "remove it, a TCP connection has only host and port.";
	override readonly schema?: AsyncSchemaInput;

	/** Protocol options */
	private protocolOptions: TcpProtocolOptions<S>;

	constructor(options: TcpProtocolOptions<S> = {} as TcpProtocolOptions<S>) {
		super();
		checkOptions(OWNER, options, OPTION_RULES);
		checkFraming(options);
		this.protocolOptions = options;
		this.schema = options.schema as AsyncSchemaInput | undefined;
	}

	/**
	 * Get protocol options
	 */
	getOptions(): TcpProtocolOptions<S> {
		return this.protocolOptions;
	}

	/** Extract transport options (exclude schema which is only for validation) */
	private getTransportOptions(): TcpProtocolOptions {
		const { schema: _schema, ...transport } = this.protocolOptions;
		return transport;
	}

	/**
	 * Create and start TCP server adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createServer(config: ServerProtocolConfig): Promise<IAsyncServerAdapter> {
		return TcpServerAdapter.create(config, this.getTransportOptions());
	}

	/**
	 * Create TCP client adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createClient(config: ClientProtocolConfig): Promise<IAsyncClientAdapter> {
		return TcpClientAdapter.create(config, this.getTransportOptions());
	}
}

/**
 * Create TCP protocol factory
 */
export function createTcpProtocol<S extends MessageService | AsyncSchemaInput = never>(
	options?: TcpProtocolOptions<S>
): TcpProtocol<S> {
	return new TcpProtocol<S>(options);
}
