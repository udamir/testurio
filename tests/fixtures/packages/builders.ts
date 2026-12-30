/**
 * Runs in a project that has the packed packages installed: every builder of testurio imported as a class.
 * Prints the names of the builders whose steps are no instances of them.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import type {
	DataSourceAdapter,
	IMQAdapter,
	IMQPublisherAdapter,
	IMQSubscriberAdapter,
	SyncServerStepBuilder as ServerSteps,
} from "testurio";
// Without `type`, as an editor adds them: a compiler that only removes types leaves the names in the import
import {
	AsyncClient,
	AsyncClientHookBuilder,
	AsyncClientStepBuilder,
	AsyncServer,
	AsyncServerHookBuilder,
	AsyncServerStepBuilder,
	Client,
	DataSource,
	DataSourceHookBuilder,
	DataSourceStepBuilder,
	HttpProtocol,
	Publisher,
	PublisherStepBuilder,
	Server,
	Subscriber,
	SubscriberHookBuilder,
	SubscriberStepBuilder,
	SubscriberSubscribeStepBuilder,
	SyncClientHookBuilder,
	SyncClientRequestBuilder,
	SyncClientStepBuilder,
	SyncServerHookBuilder,
	SyncServerStepBuilder,
	scenario,
	TestCaseBuilder,
	testCase,
} from "testurio";

interface Shop {
	buy: { request: { method: "POST"; path: "/buy" }; response: { code: 201 } };
}
interface Chat {
	clientMessages: { hello: { n: number } };
	serverMessages: { news: { text: string } };
}
interface Topics {
	orders: { id: string };
}
interface QueueMessage {
	topic: string;
	payload: unknown;
}

const LISTEN = { host: "127.0.0.1", port: 0 };
const publisher: IMQPublisherAdapter = {
	isConnected: true,
	async publish() {},
	async publishBatch() {},
	async close() {},
};
const subscriber: IMQSubscriberAdapter<QueueMessage> = {
	id: "sub",
	isConnected: true,
	async subscribe() {},
	async unsubscribe() {},
	getSubscribedTopics: () => [],
	onMessage() {},
	onError() {},
	onDisconnect() {},
	async close() {},
};
const queue: IMQAdapter<QueueMessage> = {
	type: "memory",
	createPublisher: async () => publisher,
	createSubscriber: async () => subscriber,
	async dispose() {},
};
const rows: DataSourceAdapter<number[]> = {
	type: "rows",
	config: undefined,
	async init() {},
	async dispose() {},
	getClient: () => [1],
	isConnected: () => true,
	on: () => () => {},
};

const api = new Client("api", { protocol: new HttpProtocol<Shop>(), targetAddress: LISTEN });
const shop = new Server("shop", { protocol: new HttpProtocol<Shop>(), listenAddress: LISTEN });
const chat = new AsyncClient("chat", { protocol: new TcpProtocol<Chat>(), targetAddress: LISTEN });
const room = new AsyncServer("room", { protocol: new TcpProtocol<Chat>(), listenAddress: LISTEN });
const pub = new Publisher<Topics>("pub", { adapter: queue });
const sub = new Subscriber<Topics>("sub", { adapter: queue });
const db = new DataSource("db", { adapter: rows });

/** By the name of the class */
const found: Record<string, boolean> = {};

const collect = testCase("Builders", (test) => {
	const client = test.use(api);
	const server: ServerSteps<HttpProtocol<Shop>> = test.use(shop);
	const asyncClient = test.use(chat);
	const asyncServer = test.use(room);
	const messages = test.use(sub);
	const source = test.use(db);
	const route = { method: "POST", path: "/buy" } as const;
	const request = client.request("buy", route);

	Object.assign(found, {
		AsyncClientHookBuilder: asyncClient.onEvent("news") instanceof AsyncClientHookBuilder,
		AsyncClientStepBuilder: asyncClient instanceof AsyncClientStepBuilder,
		AsyncServerHookBuilder: asyncServer.onMessage("hello") instanceof AsyncServerHookBuilder,
		AsyncServerStepBuilder: asyncServer instanceof AsyncServerStepBuilder,
		DataSourceHookBuilder: source.exec("rows", async (list) => list) instanceof DataSourceHookBuilder,
		DataSourceStepBuilder: source instanceof DataSourceStepBuilder,
		PublisherStepBuilder: test.use(pub) instanceof PublisherStepBuilder,
		SubscriberHookBuilder: messages.waitMessage("orders") instanceof SubscriberHookBuilder,
		SubscriberStepBuilder: messages instanceof SubscriberStepBuilder,
		SubscriberSubscribeStepBuilder: messages.subscribe("orders") instanceof SubscriberSubscribeStepBuilder,
		SyncClientHookBuilder: client.onResponse("buy") instanceof SyncClientHookBuilder,
		SyncClientRequestBuilder: request instanceof SyncClientRequestBuilder,
		SyncClientStepBuilder: client instanceof SyncClientStepBuilder,
		SyncServerHookBuilder: server.onRequest("buy", route) instanceof SyncServerHookBuilder,
		SyncServerStepBuilder: server instanceof SyncServerStepBuilder,
		TestCaseBuilder: test instanceof TestCaseBuilder,
	});
	throw new Error("Only the builders are needed, no step has to run");
});

const run = scenario({ name: "Builders", components: [api, shop, chat, room, pub, sub, db] }).run(collect);

void run.then(() => console.log(JSON.stringify(found)));
