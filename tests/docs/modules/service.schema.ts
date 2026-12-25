/** Stands for the file that `testurio generate` writes for a .proto file */
import { z } from "zod";

export const userServiceSchema = {
	GetUser: {
		request: z.object({ payload: z.object({ user_id: z.number() }) }),
		response: z.object({ payload: z.object({ id: z.number(), name: z.string() }) }),
	},
};

export interface UserService {
	GetUser: {
		request: z.infer<typeof userServiceSchema.GetUser.request>;
		response: z.infer<typeof userServiceSchema.GetUser.response>;
	};
}
