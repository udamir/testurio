/**
 * T-18: the builders that testurio exports are the classes of the steps that the components return.
 * Compiled by public-api.test.ts and by the typecheck of the repository.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import * as testurio from "testurio";
import {
	AsyncClient,
	type AsyncClientHookBuilder,
	type AsyncClientStepBuilder,
	AsyncServer,
	type AsyncServerHookBuilder,
	type AsyncServerStepBuilder,
	Client,
	type DataSourceHookBuilder,
	type DataSourceStepBuilder,
	HttpProtocol,
	type Publisher,
	type PublisherStepBuilder,
	Server,
	type Subscriber,
	type SubscriberHookBuilder,
	type SubscriberStepBuilder,
	type SubscriberSubscribeStepBuilder,
	type SyncClientHookBuilder,
	type SyncClientRequestBuilder,
	type SyncClientStepBuilder,
	type SyncServerHookBuilder,
	type SyncServerStepBuilder,
	type TestCaseBuilder,
	testCase,
} from "testurio";

type StepsOf<C extends { createStepBuilder(...args: never[]): unknown }> = ReturnType<C["createStepBuilder"]>;
/** True only for the same type, not for one that is only assignable */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(_isEqual: Equal<A, B>): void => {};

interface Shop {
	buy: {
		request: { method: "POST"; path: "/buy"; body: { n: number } };
		response: { code: 201; body: { id: string } };
	};
}
interface Chat {
	clientMessages: { hello: { n: number } };
	serverMessages: { news: { text: string } };
}

const http = new HttpProtocol<Shop>();
const tcp = new TcpProtocol<Chat>();
const address = { host: "127.0.0.1", port: 1 };
const api = new Client("api", { protocol: http, targetAddress: address });
const shop = new Server("shop", { protocol: http, listenAddress: address });
const chat = new AsyncClient("chat", { protocol: tcp, targetAddress: address });
const room = new AsyncServer("room", { protocol: tcp, listenAddress: address });

export const steps = testCase("the steps of the components", (test) => {
	same<typeof test, TestCaseBuilder>(true);

	const client = test.use(api);
	const server = test.use(shop);
	const asyncClient = test.use(chat);
	const asyncServer = test.use(room);
	same<typeof client, SyncClientStepBuilder<HttpProtocol<Shop>>>(true);
	same<typeof server, SyncServerStepBuilder<HttpProtocol<Shop>>>(true);
	same<typeof asyncClient, AsyncClientStepBuilder<TcpProtocol<Chat>>>(true);
	same<typeof asyncServer, AsyncServerStepBuilder<TcpProtocol<Chat>>>(true);

	const request = client.request("buy", { method: "POST", path: "/buy", body: { n: 1 } });
	same<typeof request, SyncClientRequestBuilder<HttpProtocol<Shop>, "buy">>(true);
	const answer: SyncClientHookBuilder<{ code: 201; body: { id: string } }> = client
		.onResponse("buy")
		.transform((response) => response);
	answer.assert((response) => response.code === 201);

	const mock = server.onRequest("buy", { method: "POST", path: "/buy" });
	type Sent = typeof mock extends SyncServerHookBuilder<infer _Payload, infer _Response, infer T> ? T : "other";
	same<Sent extends "other" ? true : false, false>(true);

	const news = asyncClient.onEvent("news").transform(({ text }) => text.length);
	same<typeof news, AsyncClientHookBuilder<number>>(true);
	const hello = asyncServer.onMessage("hello").transform(({ n }) => ({ n: n + 1 }));
	const sameHello: AsyncServerHookBuilder<{ n: number }> = hello;
	sameHello.assert(({ n }) => n === 1);
});

// Helpers of a test, as the docs write them

interface Topics {
	orders: { id: string };
}

export function buy(client: SyncClientStepBuilder<HttpProtocol<Shop>>): void {
	client.request("buy", { method: "POST", path: "/buy", body: { n: 1 } });
}

export function rows(source: DataSourceStepBuilder<{ query(sql: string): Promise<number[]> }>) {
	const read: DataSourceHookBuilder<number[]> = source.exec("rows", (client) => client.query("x"));
	return read;
}

export function send(publisher: PublisherStepBuilder<Topics>): void {
	publisher.publish("orders", { id: "x" });
}

export function hear(subscriber: SubscriberStepBuilder<Topics>) {
	const hook = subscriber.waitMessage("orders");
	type Heard = typeof hook extends SubscriberHookBuilder<infer Message> ? Message : "other";
	same<Heard extends "other" ? true : false, false>(true);
	const action: SubscriberSubscribeStepBuilder = subscriber.subscribe("orders");
	return [hook, action];
}

same<StepsOf<Publisher>, PublisherStepBuilder>(true);
same<StepsOf<Subscriber>, SubscriberStepBuilder>(true);

// They are classes, so they narrow a value

export function answerOf(steps: SyncClientStepBuilder<HttpProtocol<Shop>> | SubscriberStepBuilder<Topics>): object {
	if (steps instanceof testurio.SyncClientStepBuilder) return steps.onResponse("buy");
	return steps.waitMessage("orders");
}

export const builders = [
	testurio.AsyncClientHookBuilder,
	testurio.AsyncClientStepBuilder,
	testurio.AsyncServerHookBuilder,
	testurio.AsyncServerStepBuilder,
	testurio.DataSourceHookBuilder,
	testurio.DataSourceStepBuilder,
	testurio.PublisherStepBuilder,
	testurio.SubscriberHookBuilder,
	testurio.SubscriberStepBuilder,
	testurio.SubscriberSubscribeStepBuilder,
	testurio.SyncClientHookBuilder,
	testurio.SyncClientRequestBuilder,
	testurio.SyncClientStepBuilder,
	testurio.SyncServerHookBuilder,
	testurio.SyncServerStepBuilder,
	testurio.TestCaseBuilder,
];

// @ts-expect-error a test case is no step of a client
export const wrong: testurio.SyncClientStepBuilder = new testurio.TestCaseBuilder(new Map());
