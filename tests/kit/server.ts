/**
 * `Server` once more, as the author of a module writes it: with `testurio` and `testurio/extend` only. The tests of
 * testurio/extend compare it with the native component, and check the types of its steps.
 */

import {
	type Address,
	type AnswerWork,
	answerWork,
	type ISyncProtocol,
	type SchemaLike,
	type TargetAddress,
} from "testurio";
import { defineComponent, event } from "testurio/extend";

type Service<P extends ISyncProtocol> = P["$types"];
type Name<P extends ISyncProtocol> = keyof Service<P> & string;
type RequestOf<T> = T extends { serverRequest: infer R } ? R : T extends { request: infer R } ? R : unknown;
type ResponseOf<T> = T extends { response: infer R } ? R : unknown;
type AnswerOf<T> = T extends { responses: infer R } ? R : ResponseOf<T>;
type Matching<T> = { matcher?: (request: RequestOf<T>) => boolean };
/** What says which requests of an operation these are */
type RouteOf<T> = T extends { request: { method: infer M; path: infer U } } ? { method: M; path: U } : object;

/** One request with all that belongs to it */
interface Exchange {
	operation: string;
	request: unknown;
}

const request = event<unknown, unknown, Exchange>("request");
const response = event<unknown, unknown, Exchange>("response");

export interface KitServerOptions<P extends ISyncProtocol> {
	protocol: P;
	listenAddress: Address;
	/** With it the component is a proxy */
	targetAddress?: TargetAddress;
	schema?: (operation: string, kind: string) => SchemaLike | undefined;
}

export function kitServer<P extends ISyncProtocol>(name: string, options: KitServerOptions<P>) {
	const { protocol, listenAddress, targetAddress, schema } = options;
	const recognise = (operation: string, route: object) => {
		const matcher = protocol.createMessageTypeMatcher?.(operation, route) ?? operation;
		return ({ request: sent }: Exchange, arrived: string) =>
			typeof matcher === "string" ? matcher === arrived : matcher(arrived, sent);
	};
	function requestOf<T>(operation: string, route: object) {
		return request.of<RequestOf<T>, AnswerOf<T>>(operation, recognise(operation, route));
	}
	function responseOf<T>(operation: string, route: object) {
		return response.of<ResponseOf<T>, AnswerOf<T>>(operation, recognise(operation, route));
	}

	/** Streams of answers that are still sent */
	const open = new Map<AnswerWork, string>();

	return defineComponent({
		kind: "Server",
		name,
		role: targetAddress ? "proxy" : "server",
		start: async ({ emit, fail }) => {
			const target = typeof targetAddress === "function" ? await targetAddress() : targetAddress;
			const adapter = await protocol.createServer({ listenAddress });
			const backend = target && (await protocol.createClient({ targetAddress: target }));
			adapter.onRequest<unknown, unknown>(async (operation, sent, context) => {
				const exchange = { operation, request: sent };
				const asked = await emit(request.of(operation), sent, exchange);
				if (asked.kind === "answer") {
					// An answer that is a stream has not ended yet. A broken one breaks the test case
					const work = protocol.checkAnswer?.(asked.answer) ? undefined : answerWork(asked.answer);
					if (work) {
						open.set(work, operation);
						work.done.then(
							() => open.delete(work),
							(error: unknown) => {
								if (open.delete(work)) fail(error);
							}
						);
					}
					return { kind: "answer", response: asked.answer };
				}
				if (asked.kind === "drop") return { kind: "drop" };
				if (!backend) return { kind: "unhandled" };
				const received = await backend.request<unknown, unknown>(operation, asked.message, {
					signal: context?.signal,
					received: sent,
				});
				const returned = await emit(response.of(operation), received, exchange);
				if (returned.kind === "answer") return { kind: "answer", response: returned.answer };
				if (returned.kind === "drop") return { kind: "drop" };
				return { kind: "answer", response: returned.message, received };
			});
			return { adapter, backend };
		},
		stepsEnded: ({ warn }) => {
			for (const [work, operation] of open) {
				warn("server/OPEN_STREAM", `the answer to "${operation}" has not ended`);
				open.delete(work);
				work.stop?.();
			}
		},
		stop: async ({ adapter, backend }) => {
			await adapter.stop();
			await backend?.close();
		},
		expose: (state) => ({
			get address(): Address {
				return { ...listenAddress, port: state().adapter.address.port };
			},
		}),
		addresses: (state) => ({ listen: state?.adapter.address ?? listenAddress }),
		schema: schema && (({ kind, operation }) => schema(operation, kind)),
		steps: (make) => ({
			onRequest: <K extends Name<P>>(
				operation: K,
				{ matcher, ...route }: RouteOf<Service<P>[K]> & Matching<Service<P>[K]>
			) =>
				make.on(requestOf<Service<P>[K]>(operation, route), {
					matcher,
					methods: ({ answer }) => ({ mockResponse: answer }),
				}),
			waitRequest: <K extends Name<P>>(
				operation: K,
				{ matcher, ...route }: RouteOf<Service<P>[K]> & Matching<Service<P>[K]>
			) =>
				make.wait(requestOf<Service<P>[K]>(operation, route), {
					matcher,
					methods: ({ answer }) => ({ mockResponse: answer }),
				}),
			onResponse: <K extends Name<P>>(operation: K, route: RouteOf<Service<P>[K]>) =>
				make.on(responseOf<Service<P>[K]>(operation, route)),
		}),
	});
}
