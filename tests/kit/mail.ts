/** A wrapper over the API of a mail service, as somebody writes it who wants to check an integration */

import { defineComponent, moduleError } from "testurio/extend";

export interface Draft {
	to: string;
	subject: string;
}
export interface Mail {
	id: string;
	status: "queued" | "delivered";
}

const Mail = {
	/** Only checks, and says so to the compiler */
	parse(value: unknown): asserts value is Mail {
		const { id, status } = Object(value);
		if (typeof id === "string" && (status === "queued" || status === "delivered")) return;
		throw new Error("not a mail: it needs an id and a status");
	},
};

export function mailService(name: string, { url, key }: { url: () => string; key: string }) {
	const ask = async (path: string, signal: AbortSignal, body?: Draft): Promise<unknown> => {
		const headers = { "x-api-key": key };
		const response = await fetch(`${url()}${path}`, {
			method: body ? "POST" : "GET",
			headers,
			body: body && JSON.stringify(body),
			signal,
		});
		if (response.ok) return response.json();
		const error = moduleError("mail/REFUSED", `the mail service answers ${response.status} to ${path}`);
		// What a library puts on its errors: the request with its headers
		throw Object.assign(error, { request: { apiKey: key } });
	};
	return defineComponent({
		kind: "MailService",
		name,
		secrets: ["apiKey"],
		steps: (make) => ({
			send: (draft: Draft) => make.call(draft.to, ({ signal }) => ask("/mails", signal, draft), { schema: Mail }),
			read: (id: string) => make.call(id, ({ signal }) => ask(`/mails/${id}`, signal), { schema: Mail }),
		}),
	});
}
