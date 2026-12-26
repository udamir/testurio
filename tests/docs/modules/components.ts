/** The `components.ts` of the guide "Keep Components Running" */

import { Client, HttpProtocol, Server } from "testurio";

export const gateway = new Server("gateway", {
	protocol: new HttpProtocol(),
	listenAddress: { host: "localhost", port: 3000 },
	targetAddress: { host: "localhost", port: 4000 },
	lifetime: "run",
});
export const orders = new Client("orders", {
	protocol: new HttpProtocol(),
	targetAddress: { host: "localhost", port: 3000 },
});
