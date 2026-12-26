/** A project without the package of an adapter: the list is empty, and topics and payloads are still checked */

import {
	type IMQAdapter,
	type IMQPublisherAdapter,
	type IMQSubscriberAdapter,
	Publisher,
	type TestCaseBuilder,
} from "testurio";

/** An adapter whose author has given no types */
type AnyValue = ReturnType<typeof JSON.parse>;
interface UntypedAdapter extends IMQAdapter<AnyValue, AnyValue, AnyValue> {
	createPublisher(): Promise<IMQPublisherAdapter<AnyValue, AnyValue>>;
	createSubscriber(): Promise<IMQSubscriberAdapter<AnyValue>>;
}

export function untyped(test: TestCaseBuilder, adapter: UntypedAdapter): void {
	const publisher = test.use(new Publisher<{ a: number }, UntypedAdapter>("pub", { adapter }));
	publisher.publish("a", 1);
	// @ts-expect-error the options are not known
	publisher.publish("a", 1, { key: "1" });
	// @ts-expect-error a wrong payload
	publisher.publishBatch("a", [{ payload: "1" }]);
}

export function declareSteps(test: TestCaseBuilder, adapter: IMQAdapter): void {
	const publisher = test.use(new Publisher<{ a: number }>("pub", { adapter }));
	publisher.publish("a", 1);
	// @ts-expect-error a wrong payload
	publisher.publish("a", "1");
	// @ts-expect-error the options are not known
	publisher.publish("a", 1, { key: "1" });
}
