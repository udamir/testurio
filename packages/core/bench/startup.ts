/** Import of each package in a new process */

import { runBench } from "./lib/runner.ts";

const PACKAGES = {
	core: "testurio",
	ws: "@testurio/protocol-ws",
	tcp: "@testurio/protocol-tcp",
	grpc: "@testurio/protocol-grpc",
};

await runBench(
	"startup",
	Object.entries(PACKAGES).map(([id, name]) => ({
		id: `import ${id}`,
		worker: "startup-worker.ts",
		args: { name },
		short: id === "core",
	}))
);
