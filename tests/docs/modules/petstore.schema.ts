/** Stands for the file that `testurio generate` writes for an OpenAPI document */
import { z } from "zod";

export const petStoreSchema = {
	getPet: {
		request: z.object({ method: z.literal("GET"), path: z.string() }),
		response: z.object({ code: z.literal(200), body: z.object({ id: z.number(), name: z.string() }) }),
	},
};

export interface PetStore {
	getPet: {
		request: z.infer<typeof petStoreSchema.getPet.request>;
		response: z.infer<typeof petStoreSchema.getPet.response>;
	};
}
