import type { LateAdapter } from "./memory.js";

declare module "testurio" {
	interface MQAdapters {
		late: LateAdapter;
	}
}
