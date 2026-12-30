/** Helpers whose types only the compiler writes down: the declarations name the builders of testurio */

import type { KafkaAdapter } from "@testurio/adapter-kafka";
import type { TcpProtocol } from "@testurio/protocol-tcp";
import {
	type AsyncClient,
	type AsyncClientStepBuilder,
	type AsyncServerStepBuilder,
	type DataSourceStepBuilder,
	type HttpProtocol,
	type PublisherStepBuilder,
	type SubscriberStepBuilder,
	SyncClientStepBuilder,
	type SyncServerStepBuilder,
	type TestCaseBuilder,
} from "testurio";
import type { Topics } from "./index.js";

interface Shop {
	buy: { request: { method: "POST"; path: "/buy" }; response: { code: 201; body: { id: string } } };
}
interface Chat {
	clientMessages: { hello: { n: number } };
	serverMessages: { news: { text: string } };
}
type Http = HttpProtocol<Shop>;
type Tcp = TcpProtocol<Chat>;

export const buy = (client: SyncClientStepBuilder<Http>) => ({
	request: client.request("buy", { method: "POST", path: "/buy" }),
	response: client.onResponse("buy"),
	id: client.onResponse("buy").transform(({ body }) => body.id),
});
export const sell = (server: SyncServerStepBuilder<Http>) => server.onRequest("buy", { method: "POST", path: "/buy" });
export const hear = (client: AsyncClientStepBuilder<Tcp>) => client.onEvent("news");
export const answer = (server: AsyncServerStepBuilder<Tcp>) => server.onMessage("hello");
export const read = (source: DataSourceStepBuilder<number[]>) => source.exec("rows", async (rows) => rows.length);
export const send = (publisher: PublisherStepBuilder<Topics, KafkaAdapter>) => publisher.publish("users", null);
export const listen = (subscriber: SubscriberStepBuilder<Topics>) => ({
	action: subscriber.subscribe("users"),
	message: subscriber.waitMessage("users"),
});
export const stepsOf = (test: TestCaseBuilder, client: AsyncClient<Tcp>) => test.use(client);
/** The class itself, and one that extends it */
export const isClient = (steps: object) => steps instanceof SyncClientStepBuilder;
export class ShopSteps extends SyncClientStepBuilder<Http> {
	buy() {
		return this.request("buy", { method: "POST", path: "/buy" });
	}
}
