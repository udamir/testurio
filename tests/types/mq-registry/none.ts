/** A project without the package of an adapter: the list is empty, and topics and payloads are still checked */

import { type IMQAdapter, Publisher, type TestCaseBuilder } from "testurio";

export function declareSteps(test: TestCaseBuilder, adapter: IMQAdapter): void {
	const publisher = test.use(new Publisher<{ a: number }>("pub", { adapter }));
	publisher.publish("a", 1);
	// @ts-expect-error a wrong payload
	publisher.publish("a", "1");
	// @ts-expect-error the options are not known
	publisher.publish("a", 1, { key: "1" });
}
