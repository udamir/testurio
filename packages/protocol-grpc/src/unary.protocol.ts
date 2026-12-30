/**
 * gRPC Unary Protocol
 *
 * Protocol for gRPC unary (request/response) calls.
 * Supports client connections, mock servers, and proxy servers.
 *
 * Flexible type system:
 * - Loose mode (no type parameter): Any operation ID accepted
 * - Strict mode (with type parameter): Only defined operations allowed
 *
 * @example Loose mode
 * ```typescript
 * const protocol = new GrpcUnaryProtocol({
 *   protoPath: './greeter.proto',
 * });
 * // client.request('AnyMethod', { payload: { ... } })
 * ```
 *
 * @example Strict mode
 * ```typescript
 * interface GreeterService {
 *   SayHello: { request: { payload: { name: string } }; response: { payload: { message: string } } };
 * }
 * const protocol = new GrpcUnaryProtocol<GreeterService>({
 *   protoPath: './greeter.proto',
 * });
 * // client.request('SayHello', { payload: { name: 'World' } })
 * ```
 */

import type {
	ClientProtocolConfig,
	InferSyncService,
	InvalidPart,
	ISyncClientAdapter,
	ISyncProtocol,
	ISyncServerAdapter,
	MessageDirection,
	SchemaDefinition,
	ServerProtocolConfig,
	SyncSchemaInput,
	UnknownFields,
} from "testurio";
import { BaseSyncProtocol } from "testurio";
import { checkOptions, checkSchemaMap, type OptionRules } from "testurio/internal";
import { checkAnswer, checkFields, checkRequest, describeStatus, toAnswer, toRequest } from "./message-checks";
import { COMMON_RULES, NO_PATH_HINT } from "./options";
import { refuseStream, SchemaRegistry } from "./schema-loader";
import type {
	DefaultGrpcUnaryOperations,
	GrpcErrorAnswer,
	GrpcOperationRequest,
	GrpcOperationResponse,
	GrpcService,
	GrpcStatusFields,
	GrpcUnaryOperations,
	GrpcUnaryProtocolOptions,
} from "./types";
import { GrpcUnaryClientAdapter, GrpcUnaryServerAdapter } from "./unary.adapters";

const OWNER = "GrpcUnaryProtocol";
const OPTION_RULES: OptionRules = {
	...COMMON_RULES,
	schema: (owner, path, value) => checkSchemaMap(owner, path, value, "sync"),
};

/**
 * Resolve gRPC unary protocol type from generic parameter.
 *
 * Three cases:
 * 1. S = never → DefaultGrpcUnaryOperations (loose mode)
 * 2. S = SyncSchemaInput → InferSyncService<S> (schema inference)
 * 3. S = explicit type → GrpcUnaryOperations<S> (backward compat with wrapping)
 */
type ResolveGrpcUnaryType<S> = [S] extends [never]
	? DefaultGrpcUnaryOperations
	: S extends SyncSchemaInput
		? InferSyncService<S>
		: GrpcUnaryOperations<S>;

/**
 * gRPC Unary Protocol
 *
 * Implements synchronous request/response pattern for gRPC unary calls.
 *
 * @template S - Schema input, explicit service type, or never (loose mode)
 *   - If omitted: loose mode (any operation ID accepted)
 *   - If SyncSchemaInput: schema inference mode
 *   - If explicit type: strict mode (only defined operations allowed)
 *
 * @example Strict mode (specific operations)
 * ```typescript
 * interface MyService {
 *   GetUser: { request: { payload: { id: number } }; response: { payload: { name: string } } };
 * }
 * const protocol = new GrpcUnaryProtocol<MyService>({ protoPath: './service.proto' });
 * ```
 */
export class GrpcUnaryProtocol<S extends GrpcService<S> = never>
	extends BaseSyncProtocol<ResolveGrpcUnaryType<S>, GrpcOperationRequest, GrpcOperationResponse>
	implements ISyncProtocol<ResolveGrpcUnaryType<S>, GrpcOperationRequest, GrpcOperationResponse>
{
	readonly type = "grpc-unary";
	readonly noPathHint = NO_PATH_HINT;
	override readonly schema?: SyncSchemaInput;
	/** Phantom types of what every response has besides its message, and of a mock that ends a call with a status */
	declare readonly $statusFields: GrpcStatusFields;
	declare readonly $failedAnswer: GrpcErrorAnswer;

	private readonly registry: SchemaRegistry;

	constructor(private readonly options: GrpcUnaryProtocolOptions<S> = {} as GrpcUnaryProtocolOptions<S>) {
		super();
		checkOptions(OWNER, options, OPTION_RULES);
		this.schema = options.schema as SyncSchemaInput | undefined;
		this.registry = new SchemaRegistry(OWNER, options.protoPath);
	}

	/**
	 * Load other .proto files than those of the options
	 */
	async loadSchema(schemaPath: string | string[]): Promise<SchemaDefinition> {
		return this.registry.replace(schemaPath);
	}

	/**
	 * Create and start gRPC server adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createServer(config: ServerProtocolConfig): Promise<ISyncServerAdapter> {
		const { serviceName, channelOptions } = this.options;
		const schema = await this.registry.load();
		if (serviceName !== undefined) schema.service(serviceName);
		return GrpcUnaryServerAdapter.create(config, { schema, channelOptions });
	}

	/**
	 * Create gRPC client adapter (v3 API)
	 * Component owns the returned adapter
	 */
	async createClient(config: ClientProtocolConfig): Promise<ISyncClientAdapter> {
		const { serviceName, channelOptions } = this.options;
		const schema = await this.registry.load();
		const service = schema.service(serviceName);
		const timeout = config.timeouts?.requestTimeout ?? this.options.timeout;
		return GrpcUnaryClientAdapter.create(config, { schema, service, channelOptions, timeout });
	}

	checkRequest(request: unknown): InvalidPart | undefined {
		return checkRequest(request);
	}

	checkAnswer(answer: unknown): InvalidPart | undefined {
		return checkAnswer(answer);
	}

	/** Requests and answers are `{ payload }`, and the payload has the fields of the .proto files */
	checkMessage(operation: string, direction: MessageDirection, message: unknown): UnknownFields | undefined {
		const isRequest = direction === "request";
		const { schema } = this.registry;
		const { serviceName } = this.options;
		// A client knows its service, a server only the names of the methods
		const method = isRequest
			? schema?.method(schema.service(serviceName), operation, refuseStream)
			: schema?.findMethod(operation, serviceName);
		const { payload } = isRequest ? toRequest(operation, message) : toAnswer(operation, message);
		if (!schema || payload === undefined) return undefined;
		return checkFields(schema, method, { operation, side: isRequest ? "request" : "response", message: payload });
	}

	describeFailure(response: unknown): string | undefined {
		return describeStatus(response);
	}
}

/**
 * Create gRPC unary protocol factory
 *
 * @template S - Schema input, explicit service type, or never (loose mode)
 */
export function createGrpcUnaryProtocol<S extends GrpcService<S> = never>(
	options: GrpcUnaryProtocolOptions<S> = {} as GrpcUnaryProtocolOptions<S>
): GrpcUnaryProtocol<S> {
	return new GrpcUnaryProtocol<S>(options);
}
