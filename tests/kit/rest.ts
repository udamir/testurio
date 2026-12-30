/** The main functions of `DataSource`, `Publisher`, `Subscriber` and `AsyncClient`, built with `testurio/extend` */

import {
	type DataSourceAdapter,
	type DisconnectReason,
	type ExecContext,
	type IAsyncProtocol,
	type IMQAdapter,
	JsonCodec,
	type TargetAddress,
	type ValueOrFactory,
} from "testurio";
import { defineComponent, event } from "testurio/extend";

export const kitDataSource = <C>(name: string, adapter: DataSourceAdapter<C>) =>
	defineComponent({
		kind: "DataSource",
		name,
		role: "resource",
		start: async () => {
			await adapter.init();
			return adapter.getClient();
		},
		stop: () => adapter.dispose(),
		steps: (make) => ({
			exec: <T>(title: string, work: (client: C, context: Partial<ExecContext>) => Promise<T>) =>
				make.call(title, ({ state, signal }) => work(state, { signal })),
		}),
	});

export const kitPublisher = <Topics extends object>(name: string, adapter: IMQAdapter<{ payload: unknown }>) =>
	defineComponent({
		kind: "Publisher",
		name,
		role: "resource",
		// Shared with a Subscriber, and closed after both
		resources: [adapter],
		start: () => adapter.createPublisher(new JsonCodec()),
		stop: (out) => out.close(),
		steps: (make) => ({
			publish: <K extends keyof Topics & string>(topic: K, payload: ValueOrFactory<Topics[K]>) =>
				make.action(topic, async ({ state, value, record }) => {
					const sent = await value(payload);
					record({ message: sent });
					await state.publish(topic, sent);
				}),
		}),
	});

/** One subscription for each test case, made before its first action */
export const kitSubscriber = <Topics extends object>(name: string, adapter: IMQAdapter<{ payload: unknown }>) => {
	const message = event<unknown>("message");
	return defineComponent({
		kind: "Subscriber",
		name,
		role: "resource",
		resources: [adapter],
		testCase: {
			open: async ({ emit, fail }) => {
				const own = await adapter.createSubscriber(new JsonCodec());
				own.onMessage(async (topic, { payload }) => {
					// The test knows of the failure. The queue may send the message again
					return emit(message.of(topic), payload).then(
						(told) => !told.hasFailed,
						(error: unknown) => {
							fail(error);
							return false;
						}
					);
				});
				own.onError(fail);
				return own;
			},
			close: (own) => own.close(),
		},
		hooksReady: async ({ operations, own }) => (await own()).subscribe([...operations]),
		steps: (make) => ({
			onMessage: <K extends keyof Topics & string>(topic: K, matcher?: (payload: Topics[K]) => boolean) =>
				make.on(message.of<Topics[K]>(topic), { matcher }),
			waitMessage: <K extends keyof Topics & string>(topic: K, matcher?: (payload: Topics[K]) => boolean) =>
				make.wait(message.of<Topics[K]>(topic), { matcher }),
		}),
	});
};

export interface Messages {
	clientMessages: object;
	serverMessages: object;
}
type Out<P extends IAsyncProtocol> = P["$types"] extends Messages ? P["$types"]["clientMessages"] : never;
type In<P extends IAsyncProtocol> = P["$types"] extends Messages ? P["$types"]["serverMessages"] : never;
type Matching<T> = { matcher?: (payload: T) => boolean };

const ended = event<DisconnectReason>("disconnect");
const arrived = event<unknown>("event");

export const kitAsyncClient = <P extends IAsyncProtocol>(
	name: string,
	{ protocol, targetAddress }: { protocol: P; targetAddress: TargetAddress }
) =>
	defineComponent({
		kind: "AsyncClient",
		name,
		testCase: {
			open: async ({ emit, fail }) => {
				const target = typeof targetAddress === "function" ? await targetAddress() : targetAddress;
				const connection = await protocol.createClient({ targetAddress: target });
				connection.onMessage(({ type, payload }) => {
					emit(arrived.of(type), payload).catch(fail);
				});
				connection.onClose((reason = {}) => {
					emit(ended, reason).catch(fail);
				});
				connection.onError(fail);
				return connection;
			},
			close: (connection) => connection.close(),
		},
		steps: (make) => ({
			connect: () =>
				make.action(async ({ own }) => {
					await own();
				}),
			sendMessage: <K extends keyof Out<P> & string>(type: K, payload: ValueOrFactory<Out<P>[K]>) =>
				make.action(type, async ({ own, value }) => (await own()).send({ type, payload: await value(payload) })),
			disconnect: () => make.action(async ({ own }) => (await own()).close()),
			onEvent: <K extends keyof In<P> & string>(type: K, options: Matching<In<P>[K]> = {}) =>
				make.on(arrived.of<In<P>[K]>(type), options),
			waitEvent: <K extends keyof In<P> & string>(type: K, options: Matching<In<P>[K]> = {}) =>
				make.wait(arrived.of<In<P>[K]>(type), options),
			waitDisconnect: () => make.wait(ended),
		}),
	});
