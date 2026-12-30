/**
 * gRPC Stream Protocol
 *
 * Protocol for the streams of gRPC: from the client, from the server, and in both directions.
 * Supports client connections, mock servers, and proxy servers.
 *
 * Flexible type system:
 * - Loose mode (no type parameter): Any message type accepted
 * - Strict mode (with type parameter): Only defined message types allowed
 *
 * @example Loose mode
 * ```typescript
 * const protocol = new GrpcStreamProtocol({
 *   protoPath: './chat.proto',
 *   methodName: 'Chat',
 * });
 * // client.sendMessage('message', { message: { text: 'Hello' } })
 * ```
 *
 * @example Strict mode
 * ```typescript
 * interface ChatService {
 *   clientMessages: { message: { message: { text: string } } };
 *   serverMessages: { reply: { reply: { text: string; timestamp: number } } };
 * }
 * const protocol = new GrpcStreamProtocol<ChatService>({
 *   protoPath: './chat.proto',
 *   methodName: 'Chat',
 * });
 * // client.sendMessage('message', { message: { text: 'Hello' } })
 * ```
 */

import type {
	AsyncSchemaInput,
	ClientProtocolConfig,
	IAsyncClientAdapter,
	IAsyncProtocol,
	IAsyncServerAdapter,
	InferAsyncMessages,
	MessageDirection,
	MessageService,
	SchemaDefinition,
	ServerProtocolConfig,
	UnknownFields,
} from "testurio";
import { BaseAsyncProtocol } from "testurio";
import { checkOptions, checkSchemaMap, DEFAULT_TIMEOUTS, type OptionRules } from "testurio/internal";
import { checkFields } from "./message-checks";
import { COMMON_RULES, checkName, NO_PATH_HINT } from "./options";
import { type GrpcMethodDefinition, type GrpcSchema, refuseUnary, SchemaRegistry } from "./schema-loader";
import { GrpcStreamClientAdapter, GrpcStreamServerAdapter } from "./stream.adapters";
import type {
	DefaultGrpcStreamMessages,
	GrpcConnectionContext,
	GrpcStreamConnectParams,
	GrpcStreamProtocolOptions,
} from "./types";

const OWNER = "GrpcStreamProtocol";
const OPTION_RULES: OptionRules = {
	...COMMON_RULES,
	schema: (owner, path, value) => checkSchemaMap(owner, path, value, "async"),
	methodName: checkName,
};

/**
 * Resolve gRPC stream protocol type from generic parameter.
 *
 * Three cases:
 * 1. S = never → DefaultGrpcStreamMessages (loose mode)
 * 2. S = AsyncSchemaInput → InferAsyncMessages<S> (schema inference)
 * 3. S = explicit type → S as-is (backward compat)
 */
type ResolveGrpcStreamType<S> = [S] extends [never]
	? DefaultGrpcStreamMessages
	: S extends AsyncSchemaInput
		? InferAsyncMessages<S>
		: S extends MessageService
			? S
			: never;

/**
 * gRPC Stream Protocol
 *
 * Implements the streams of gRPC.
 *
 * - Both directions: messages and events in any order.
 * - From the server: the first message of the client starts the call, and is its only one.
 * - From the client: disconnect() ends the messages, and the server answers with one event.
 *
 * The type of a message is the field of its first `oneof` that is set, otherwise the name of the method.
 *
 * @template S - Schema input, explicit messages type, or never (loose mode)
 *   - If omitted: loose mode (any message type accepted)
 *   - If AsyncSchemaInput: schema inference mode
 *   - If explicit type: strict mode (only defined message types allowed)
 */
export class GrpcStreamProtocol<S extends MessageService | AsyncSchemaInput = never>
	extends BaseAsyncProtocol<ResolveGrpcStreamType<S>, GrpcStreamConnectParams, GrpcConnectionContext>
	implements IAsyncProtocol<ResolveGrpcStreamType<S>, GrpcStreamConnectParams, GrpcConnectionContext>
{
	readonly type = "grpc-stream";
	readonly noPathHint = NO_PATH_HINT;
	override readonly schema?: AsyncSchemaInput;

	private readonly registry: SchemaRegistry;

	constructor(private readonly options: GrpcStreamProtocolOptions<S> = {} as GrpcStreamProtocolOptions<S>) {
		super();
		checkOptions(OWNER, options, OPTION_RULES);
		this.schema = options.schema as AsyncSchemaInput | undefined;
		this.registry = new SchemaRegistry(OWNER, options.protoPath);
	}

	/**
	 * Get protocol options
	 */
	getOptions(): GrpcStreamProtocolOptions<S> & { codec: { name: string } } {
		return { ...this.options, codec: { name: "protobuf" } };
	}

	/**
	 * Load other .proto files than those of the options
	 */
	async loadSchema(schemaPath: string | string[]): Promise<SchemaDefinition> {
		return this.registry.replace(schemaPath);
	}

	/**
	 * Create and start gRPC stream server adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createServer(config: ServerProtocolConfig): Promise<IAsyncServerAdapter> {
		const { serviceName, methodName, channelOptions } = this.options;
		const schema = await this.registry.load();
		if (methodName !== undefined) this.checkMethod(schema);
		else if (serviceName !== undefined) schema.service(serviceName);
		return GrpcStreamServerAdapter.create(config, { schema, channelOptions });
	}

	/**
	 * Create gRPC stream client adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createClient(config: ClientProtocolConfig): Promise<IAsyncClientAdapter> {
		const { channelOptions } = this.options;
		const schema = await this.registry.load();
		const method = this.checkMethod(schema);
		const timeout = config.timeouts?.connectionTimeout ?? this.options.timeout ?? DEFAULT_TIMEOUTS.connectionTimeout;
		return GrpcStreamClientAdapter.create(config, { schema, method, channelOptions, timeout });
	}

	private checkMethod(schema: GrpcSchema): GrpcMethodDefinition {
		const { serviceName, methodName } = this.options;
		return schema.method(schema.service(serviceName), methodName, refuseUnary);
	}

	/** The payload has the fields of the .proto files */
	checkMessage(operation: string, direction: MessageDirection, message: unknown): UnknownFields | undefined {
		const { schema } = this.registry;
		if (!schema) return undefined;
		const { serviceName, methodName } = this.options;
		// A server may have streams with different messages, and only its connection knows which one it is
		const method = methodName === undefined ? schema.onlyStream(serviceName) : this.checkMethod(schema);
		return checkFields(schema, method, {
			operation,
			side: direction === "clientMessage" ? "request" : "response",
			message,
		});
	}
}

/**
 * Create gRPC stream protocol factory
 */
export function createGrpcStreamProtocol<S extends MessageService | AsyncSchemaInput = never>(
	options: GrpcStreamProtocolOptions<S> = {} as GrpcStreamProtocolOptions<S>
): GrpcStreamProtocol<S> {
	return new GrpcStreamProtocol<S>(options);
}
