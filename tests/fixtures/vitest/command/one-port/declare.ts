import { setTimeout as delay } from "node:timers/promises";
import { scenarioTest } from "@testurio/vitest";
import { HttpProtocol, Server } from "testurio";
import { describe } from "vitest";
import { record, service } from "../../lib";

/** Each file has its own scenario, and all have the same port when PORT is set */
export function declare(name: string): void {
	describe(name, () => {
		const port = Number(process.env.PORT ?? 0);
		const own = service(name);
		const shared = new Server("shared", {
			protocol: new HttpProtocol(),
			listenAddress: { host: "127.0.0.1", port },
		});
		const test = scenarioTest({ components: [shared, ...own.components] });
		const during = async () => {
			record(`enter ${name}`);
			await delay(250);
			record(`leave ${name}`);
		};
		test("Work", own.work(name, { during }));
	});
}
