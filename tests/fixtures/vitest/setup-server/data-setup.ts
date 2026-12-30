/** A server for the whole run, as globalSetup often starts one in a container. A DELETE removes the data of the tests */

import { once } from "node:events";
import { createServer } from "node:http";
import { record } from "../record";

export default async () => {
	const server = createServer(({ method }, response) => {
		if (method === "DELETE") record("data removed");
		response.end();
	});
	await once(server.listen(0, "127.0.0.1"), "listening");
	const address = server.address();
	process.env.DATA_PORT = `${typeof address === "object" && address?.port}`;
	return () => {
		record("teardown");
		server.close();
		server.closeAllConnections();
	};
};
