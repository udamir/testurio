/**
 * AsyncClient, AsyncServer and proxies between them, for tests that hold for every protocol.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	type Address,
	AsyncClient,
	type AsyncClientOptions,
	AsyncServer,
	type AsyncServerOptions,
	type Codec,
	type IAsyncProtocol,
	type KeptAsyncClientOptions,
	scenario,
	type TestCase,
	type TestResult,
} from "testurio";
import type { Component } from "testurio/internal";
import { expectCleanEnd } from "./clean-end";
import { getFreePort } from "./free-port";

export interface AsyncService {
	clientMessages: { ping: { n: number }; ask: { n: number } };
	serverMessages: { pong: { n: number }; news: { n: number } };
}

export type AsyncTestProtocol = IAsyncProtocol<AsyncService>;
export type ProtocolName = "WebSocket" | "TCP";

export const PROTOCOLS: ProtocolName[] = ["WebSocket", "TCP"];

export function newProtocol(name: ProtocolName = "WebSocket", codec?: Codec): AsyncTestProtocol {
	return name === "TCP" ? new TcpProtocol<AsyncService>({ codec }) : new WebSocketProtocol<AsyncService>({ codec });
}

export async function newAddress(): Promise<Address> {
	return { host: "127.0.0.1", port: await getFreePort() };
}

export function newServer(
	name: string,
	listenAddress: Address,
	options: Partial<AsyncServerOptions<AsyncTestProtocol>> = {}
): AsyncServer<AsyncTestProtocol> {
	return new AsyncServer(name, { protocol: newProtocol(), listenAddress, ...options });
}

/** Options of a client in part; one with a lifetime connects at its start */
export type SomeClientOptions<P extends IAsyncProtocol> =
	| Partial<AsyncClientOptions<P>>
	| (Partial<KeptAsyncClientOptions<P>> & Pick<KeptAsyncClientOptions<P>, "autoConnect" | "lifetime">);

export function newClient(
	name: string,
	targetAddress: Address,
	options: SomeClientOptions<AsyncTestProtocol> = {}
): AsyncClient<AsyncTestProtocol> {
	return new AsyncClient(name, { protocol: newProtocol(), targetAddress, ...options });
}

/** A server and its client, which each test case connects itself */
export async function newPair(protocol?: ProtocolName) {
	const address = await newAddress();
	return {
		address,
		server: newServer("srv", address, { protocol: newProtocol(protocol) }),
		client: newClient("cli", address, { protocol: newProtocol(protocol) }),
	};
}

/** backend, proxy and client */
export async function newChain(protocol?: ProtocolName) {
	const [backendAddress, address] = [await newAddress(), await newAddress()];
	return {
		address,
		backend: newServer("backend", backendAddress, { protocol: newProtocol(protocol) }),
		proxy: newServer("proxy", address, { protocol: newProtocol(protocol), targetAddress: backendAddress }),
		client: newClient("cli", address, { protocol: newProtocol(protocol) }),
	};
}

/** Run the test cases one after another and check that nothing is left */
export async function runAll(components: Component[], ...testCases: TestCase[]): Promise<TestResult> {
	const result = await scenario({ name: "async", components }).run(testCases);
	expectCleanEnd(...components);
	return result;
}

/** The same in parallel */
export async function runParallel(components: Component[], ...testCases: TestCase[]): Promise<TestResult> {
	const result = await scenario({ name: "async", components }).run(...testCases);
	expectCleanEnd(...components);
	return result;
}
