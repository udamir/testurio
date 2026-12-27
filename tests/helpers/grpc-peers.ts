/**
 * Components and plain peers of @grpc/grpc-js for the tests of the gRPC protocols.
 */

import {
	GrpcStreamProtocol,
	type GrpcStreamProtocolOptions,
	GrpcUnaryProtocol,
	type GrpcUnaryProtocolOptions,
	loadGrpcSchema,
} from "@testurio/protocol-grpc";
import {
	type Address,
	AsyncClient,
	type AsyncClientOptions,
	AsyncServer,
	type AsyncServerOptions,
	Client,
	type ClientOptions,
	type KeptAsyncClientOptions,
	Server,
	type ServerOptions,
} from "testurio";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";

export const TEST_PROTO = "tests/proto/test-service.proto";
export const TEST_SERVICE = "test.v1.TestService";
export const SHAPES_PROTO = "tests/proto/grpc-shapes.proto";
export const SHAPES_SERVICE = "shapes.v1.Shapes";

/** Port 0: every server gets a free one */
export const ANY_PORT: Address = { host: "127.0.0.1", port: 0 };

export const unaryOptions = { protoPath: TEST_PROTO, serviceName: TEST_SERVICE };
export const shapesOptions = { protoPath: SHAPES_PROTO, serviceName: SHAPES_SERVICE };

type Listener = { readonly address: Address | undefined };

/** Known after the start */
export function addressOf(server: Listener): () => Address {
	return () => {
		if (!server.address) throw new Error("the server has no address");
		return server.address;
	};
}

export function unaryServer(
	name: string,
	{
		protocol,
		...options
	}: Partial<Omit<ServerOptions<GrpcUnaryProtocol>, "protocol">> & { protocol?: GrpcUnaryProtocolOptions } = {}
): Server<GrpcUnaryProtocol> {
	return new Server(name, {
		listenAddress: ANY_PORT,
		...options,
		protocol: new GrpcUnaryProtocol<never>({ ...unaryOptions, ...protocol }),
	});
}

export function unaryClient(
	name: string,
	target: Listener,
	{
		protocol,
		...options
	}: Partial<Omit<ClientOptions<GrpcUnaryProtocol>, "protocol">> & { protocol?: GrpcUnaryProtocolOptions } = {}
): Client<GrpcUnaryProtocol> {
	return new Client(name, {
		targetAddress: addressOf(target),
		...options,
		protocol: new GrpcUnaryProtocol<never>({ ...unaryOptions, ...protocol }),
	});
}

export function streamServer(
	name: string,
	{
		protocol,
		...options
	}: Partial<Omit<AsyncServerOptions<GrpcStreamProtocol>, "protocol">> & { protocol?: GrpcStreamProtocolOptions } = {}
): AsyncServer<GrpcStreamProtocol> {
	return new AsyncServer(name, {
		listenAddress: ANY_PORT,
		...options,
		protocol: new GrpcStreamProtocol<never>({ ...shapesOptions, ...protocol }),
	});
}

type KeptStreamOptions = Omit<KeptAsyncClientOptions<GrpcStreamProtocol>, "protocol" | "targetAddress">;

export function streamClient(
	name: string,
	target: Listener,
	{
		protocol,
		...options
	}: (Omit<Partial<AsyncClientOptions<GrpcStreamProtocol>>, "protocol"> | KeptStreamOptions) & {
		protocol?: GrpcStreamProtocolOptions;
	} = {}
): AsyncClient<GrpcStreamProtocol> {
	return new AsyncClient(name, {
		targetAddress: addressOf(target),
		...options,
		protocol: new GrpcStreamProtocol<never>({ ...shapesOptions, ...protocol }),
	});
}

export function metadataOf(entries: Array<[string, grpc.MetadataValue]>): grpc.Metadata {
	const metadata = new grpc.Metadata();
	for (const [name, value] of entries) metadata.add(name, value);
	return metadata;
}

export async function serviceOf(protoPath: string, serviceName: string): Promise<grpc.ServiceDefinition> {
	const service = (await loadGrpcSchema(protoPath)).services.get(serviceName);
	if (!service) throw new Error(`${serviceName} is not in ${protoPath}`);
	return service;
}

export interface PlainServer {
	address: Address;
	/** Number of calls of all methods */
	calls: () => number;
	stop: () => void;
	/** Takes no new connection or call; the open calls go on */
	drain: () => void;
}

/** A server that is no testurio component */
export async function startPlainServer(
	protoPath: string,
	serviceName: string,
	handlers: Record<string, grpc.UntypedHandleCall>,
	{
		port: wanted = 0,
		credentials = grpc.ServerCredentials.createInsecure(),
	}: { port?: number; credentials?: grpc.ServerCredentials } = {}
): Promise<PlainServer> {
	const server = new grpc.Server();
	let calls = 0;
	const counted = Object.entries(handlers).map(([name, handler]) => {
		const count = (...args: unknown[]) => {
			calls++;
			return Reflect.apply(handler, undefined, args);
		};
		return [name, count] as const;
	});
	server.addService(await serviceOf(protoPath, serviceName), Object.fromEntries(counted));
	const port = await new Promise<number>((resolve, reject) => {
		server.bindAsync(`127.0.0.1:${wanted}`, credentials, (error, bound) => {
			if (error) reject(error);
			else resolve(bound);
		});
	});
	return {
		address: { host: "127.0.0.1", port },
		calls: () => calls,
		stop: () => server.forceShutdown(),
		drain: () => server.tryShutdown(() => {}),
	};
}

export interface PlainAnswer {
	status: grpc.StatusObject;
	metadata?: grpc.Metadata;
	payload?: unknown;
}

/** One unary call of a client that is no testurio component. `onCall` gets the call, to cancel it. */
export async function callPlain(
	address: Address,
	method: string,
	payload: unknown,
	{
		metadata = new grpc.Metadata(),
		onCall,
	}: { metadata?: grpc.Metadata; onCall?: (call: grpc.ClientUnaryCall) => void } = {}
): Promise<PlainAnswer> {
	const { path, requestSerialize, responseDeserialize } = (await serviceOf(TEST_PROTO, TEST_SERVICE))[method];
	const client = new grpc.Client(`${address.host}:${address.port}`, grpc.credentials.createInsecure());
	return new Promise((resolve) => {
		const answer: Omit<PlainAnswer, "status"> = {};
		const call = client.makeUnaryRequest(path, requestSerialize, responseDeserialize, payload, metadata, (_, value) => {
			answer.payload = value;
		});
		call.on("metadata", (received) => {
			answer.metadata = received;
		});
		call.on("status", (status) => {
			client.close();
			resolve({ ...answer, status });
		});
		onCall?.(call);
	});
}
