/**
 * `AsyncServer` once more, with `testurio` and `testurio/extend` only: named connections (`as`, `from`, `from()`),
 * `reject()` for a connection that has ended, and a proxy with one backend connection for each client.
 */

import type {
	Address,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncProtocol,
	TargetAddress,
	ValueOrFactory,
} from "testurio";
import { defineComponent, event, moduleError } from "testurio/extend";

export interface Messages {
	clientMessages: object;
	serverMessages: object;
}
type In<P extends IAsyncProtocol> = P["$types"] extends Messages ? P["$types"]["clientMessages"] : never;
type Out<P extends IAsyncProtocol> = P["$types"] extends Messages ? P["$types"]["serverMessages"] : never;
interface Reply {
	type: string;
	payload: unknown;
}
interface Connection {
	client: IAsyncClientAdapter;
	backend?: IAsyncClientAdapter;
}

const connected = event<unknown, never, Connection>("connection");
const ended = event<DisconnectReason, never, Connection>("disconnect");
const message = event<unknown, Reply, Connection>("message");
const backendEvent = event<unknown, Reply, Connection>("event");

export interface KitAsyncServerOptions<P extends IAsyncProtocol> {
	protocol: P;
	listenAddress: Address;
	/** With it the component is a proxy */
	targetAddress?: TargetAddress;
}

export interface Of<T> {
	linkId?: string;
	/** Name the connection of the message */
	as?: string;
	matcher?: (payload: T) => boolean;
}

export function kitAsyncServer<P extends IAsyncProtocol>(name: string, options: KitAsyncServerOptions<P>) {
	const { protocol, listenAddress, targetAddress } = options;
	return defineComponent({
		kind: "AsyncServer",
		name,
		role: targetAddress ? "proxy" : "server",

		start: async ({ emit, reject, fail }) => {
			const connections = new Set<Connection>();
			/** One after another, so that a slow hook does not change the order */
			const inOrder = () => {
				let last = Promise.resolve();
				return (work: () => Promise<void>) => {
					last = last.then(work).catch(fail);
				};
			};

			// The address first: when it fails, no port is open yet
			const target = typeof targetAddress === "function" ? await targetAddress() : targetAddress;
			const adapter = await protocol.createServer({ listenAddress });

			adapter.onConnection((client) => {
				const connection: Connection = { client };
				const [fromClient, fromBackend] = [inOrder(), inOrder()];
				connections.add(connection);
				fromClient(async () => {
					await emit(connected, client.context ?? {}, connection);
				});
				if (target) {
					fromClient(async () => {
						const backend = await protocol.createClient({
							targetAddress: target,
							connectionId: client.id,
							connectParams: client.forwardParams,
						});
						connection.backend = backend;
						backend.onMessage(({ type, payload }) =>
							fromBackend(async () => {
								const told = await emit(backendEvent.of(type), payload, connection);
								if (told.kind === "pass") await client.send({ type, payload: told.message });
							})
						);
						backend.onClose((reason) => fromBackend(() => client.close(reason)));
						backend.onError(fail);
					});
				}
				client.onMessage(({ type, payload }) =>
					fromClient(async () => {
						const told = await emit(message.of(type), payload, connection);
						if (told.kind === "answer") await client.send(told.answer);
						if (told.kind === "pass") await connection.backend?.send({ type, payload: told.message });
					})
				);
				client.onError(fail);
				client.onClose((reason = {}) =>
					fromClient(async () => {
						connections.delete(connection);
						await emit(ended, reason, connection);
						const why = reason.message ?? "the client closed it";
						reject(moduleError("async-server/ENDED", `the connection has ended: ${why}`), { from: connection });
						await connection.backend?.close();
					})
				);
			});
			return { adapter, connections };
		},
		stop: ({ adapter }) => adapter.stop(),
		expose: (state) => ({
			get address(): Address {
				return { ...listenAddress, port: state().adapter.address.port };
			},
		}),

		steps: (make) => {
			const answers = <T>() => ({
				methods: ({ answer }: { answer(make: (payload: T) => Reply | Promise<Reply>): void }) => ({
					mockEvent: <E extends keyof Out<P> & string>(type: E, payload: (message: T) => Out<P>[E]) =>
						answer((sent) => ({ type, payload: payload(sent) })),
				}),
			});
			return {
				onConnection: (linkId: string, { matcher }: { matcher?: (context: unknown) => boolean } = {}) => {
					make.on(connected, { matcher, as: linkId });
				},
				waitConnection: (linkId: string, { matcher }: { matcher?: (context: unknown) => boolean } = {}) =>
					make.wait(connected, { matcher, as: linkId }),
				onMessage: <K extends keyof In<P> & string>(type: K, { linkId, as, matcher }: Of<In<P>[K]> = {}) =>
					make.on(message.of<In<P>[K]>(type), { ...answers<In<P>[K]>(), from: linkId, as, matcher }),
				waitMessage: <K extends keyof In<P> & string>(type: K, { linkId, as, matcher }: Of<In<P>[K]> = {}) =>
					make.wait(message.of<In<P>[K]>(type), { ...answers<In<P>[K]>(), from: linkId, as, matcher }),
				onEvent: <K extends keyof Out<P> & string>(type: K) => make.on(backendEvent.of<Out<P>[K]>(type)),
				waitEvent: <K extends keyof Out<P> & string>(type: K) => make.wait(backendEvent.of<Out<P>[K]>(type)),
				sendEvent: <K extends keyof Out<P> & string>(linkId: string, type: K, payload: ValueOrFactory<Out<P>[K]>) =>
					make.action(type, async ({ from, value, record }) => {
						const { client } = await from(connected, linkId);
						const sent = await value(payload);
						record({ message: sent });
						await client.send({ type, payload: sent });
					}),
				broadcast: <K extends keyof Out<P> & string>(type: K, payload: Out<P>[K]) =>
					make.action(type, ({ state }) =>
						Promise.all([...state.connections].map(({ client }) => client.send({ type, payload })))
					),
				disconnect: (linkId: string) =>
					make.action(linkId, async ({ from }) => (await from(connected, linkId)).client.close()),
				waitDisconnect: (linkId: string) => make.wait(ended, { from: linkId }),
			};
		},
	});
}
