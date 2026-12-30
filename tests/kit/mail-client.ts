/** The mail service of mail.ts, as more steps on the Client of testurio */

import { type Address, Client, HttpProtocol } from "testurio";
import { withSteps } from "testurio/extend";
import { z } from "zod";
import type { Draft, Mail } from "./mail.js";

export interface MailApi {
	send: {
		request: { method: "POST"; path: "/mails"; headers: { "x-api-key": string }; body: Draft };
		response: { code: 200; body: Mail };
	};
	read: {
		request: { method: "GET"; path: string; headers: { "x-api-key": string } };
		response: { code: 200; body: Mail };
	};
}

const ANSWER = z.object({
	code: z.literal(200),
	body: z.object({ id: z.string(), status: z.enum(["queued", "delivered"]) }),
});

export const mailClient = (name: string, targetAddress: () => Address, key: string) =>
	withSteps(new Client(name, { protocol: new HttpProtocol<MailApi>(), targetAddress }), (steps) => {
		const headers = { "x-api-key": key };
		const get = (id: string) => ({ method: "GET", path: `/mails/${id}`, headers }) as const;
		return {
			send(draft: Draft) {
				steps.request("send", { method: "POST", path: "/mails", headers, body: draft });
				return steps.onResponse("send").validate(ANSWER);
			},
			read(id: string) {
				steps.request("read", get(id));
				return steps.onResponse("read").validate(ANSWER);
			},
			waitDelivered(id: string, options: { timeout: number; interval: number }) {
				return steps.request("read", get(id)).retry(({ body }) => body.status !== "delivered", options);
			},
		};
	});
