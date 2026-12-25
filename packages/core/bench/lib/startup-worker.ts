/** Import of one package */

import { emit, workerArgs } from "./worker.ts";

const { name } = workerArgs<{ name: string }>();
const memory = process.memoryUsage().rss;
const start = performance.now();
await import(name);
emit({ importMs: performance.now() - start, memoryMb: (process.memoryUsage().rss - memory) / 2 ** 20 });
