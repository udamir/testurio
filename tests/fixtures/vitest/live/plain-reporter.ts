import TesturioReporter from "@testurio/vitest/reporter";

export default class extends TesturioReporter {
	constructor() {
		super({ view: "plain" });
	}
}
