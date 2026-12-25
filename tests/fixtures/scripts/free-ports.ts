/** Prints free ports, taken at the same time as in other processes. */

import { setTimeout as wait } from "node:timers/promises";
import { getFreePort } from "../../helpers/free-port";

const ports = await Promise.all(Array.from({ length: 30 }, getFreePort));
console.log(JSON.stringify(ports));
// The others have to look for their ports while this process has not ended
await wait(2000);
