/**
 * `Client` once more, as the author of a module writes it: several requests of one operation are paired with their
 * answers by `from`, a request is cut with `signal`, and work that no step waits for is given to `track()`.
 */

import type { ISyncProtocol, TargetAddress } from "testurio";
import { defineComponent, event } from "testurio/extend";

type Service<P extends ISyncProtocol> = P["$types"];
type Name<P extends ISyncProtocol> = keyof Service<P> & string;
type RequestOf<T> = T extends { clientRequest: infer R } ? R : T extends { request: infer R } ? R : unknown;
type ResponseOf<T> = T extends { response: infer R } ? R : unknown;

/** One request, from its declaration on */
interface Call {
	operation: string;
}

const response = event<unknown, never, Call>("response");

export function kitClient<P extends ISyncProtocol>(
	name: string,
	{ protocol, targetAddress }: { protocol: P; targetAddress: TargetAddress }
) {
	return defineComponent({
		kind: "Client",
		name,
		start: async () =>
			protocol.createClient({
				targetAddress: typeof targetAddress === "function" ? await targetAddress() : targetAddress,
			}),
		stop: (adapter) => adapter.close(),
		steps: (make) => {
			const open: Call[] = [];
			return {
				request: <K extends Name<P>>(operation: K, data: RequestOf<Service<P>[K]>) => {
					const call: Call = { operation };
					open.push(call);
					make.action(operation, ({ state, signal, emit, reject, record, track }) => {
						record({ request: data });
						// The next step starts at once. A request that fails breaks the test case, also when no onResponse() waits
						track(
							state.request<unknown, ResponseOf<Service<P>[K]>>(operation, data, { signal }).then(
								(answer) => emit(response.of<ResponseOf<Service<P>[K]>>(operation), answer, call),
								(error: unknown) => {
									const failure = error instanceof Error ? error : new Error(String(error));
									reject(failure, { from: call });
									throw failure;
								}
							)
						);
					});
				},
				onResponse: <K extends Name<P>>(operation: K) => {
					const index = open.findIndex((call) => call.operation === operation);
					const [call] = index < 0 ? [] : open.splice(index, 1);
					return make.wait(response.of<ResponseOf<Service<P>[K]>>(operation), { from: call });
				},
				/** request() with retry() of the native client: the answer is the result of the step */
				poll: <K extends Name<P>>(operation: K, data: RequestOf<Service<P>[K]>) =>
					make.call(operation, ({ state, signal }) =>
						state.request<unknown, ResponseOf<Service<P>[K]>>(operation, data, { signal })
					),
			};
		},
	});
}
