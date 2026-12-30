import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { type Decide, defineComponent, event, type ModuleContext } from "testurio/extend";

export interface Mail {
	from: string;
	to: string;
	subject: string;
	text: string;
}
export interface Refusal {
	code: number;
	reason: string;
}
export interface MailFilter {
	to: string;
	subject?: string | RegExp;
}
const mail = event<Mail, Refusal>("mail");
const matches = ({ to, subject }: MailFilter, one: Mail) =>
	one.to === to &&
	(subject === undefined || (typeof subject === "string" ? one.subject === subject : subject.test(one.subject)));

/** Speaks as much SMTP as a test needs. `take` answers for one recipient */
function talk(socket: Socket, take: (from: string, to: string, data: string) => Promise<string>) {
	let from = "",
		recipients: string[] = [],
		data: string[] | undefined;
	const reply = (line: string) => {
		if (socket.writable) socket.write(`${line}\r\n`);
	};
	reply("220 ready");
	createInterface({ input: socket }).on("line", async (line) => {
		if (data && line !== ".") {
			data.push(line.replace(/^\./, ""));
			return;
		}
		if (data) {
			const content = data.join("\n");
			data = undefined;
			const answers = await Promise.all(recipients.map((to) => take(from, to, content)));
			reply(answers.find((one) => !one.startsWith("250")) ?? "250 OK");
		} else if (/^MAIL FROM:/i.test(line)) {
			from = /<(.*)>/.exec(line)?.[1] ?? "";
			recipients = [];
			reply("250 OK");
		} else if (/^RCPT TO:/i.test(line)) {
			recipients.push(/<(.*)>/.exec(line)?.[1] ?? "");
			reply("250 OK");
		} else if (/^DATA$/i.test(line)) {
			data = [];
			reply("354 go on");
		} else if (/^QUIT$/i.test(line)) {
			reply("221 bye");
			socket.end();
		} else reply("250 OK");
	});
}

export function mailServer(name: string) {
	const asked = new Map<string, Set<string>>(); // test case id -> addresses
	const filterOf = (filter: MailFilter, id = "") => {
		asked.set(id, (asked.get(id) ?? new Set()).add(filter.to));
		return {
			label: filter.to,
			matcher: (one: Mail) => matches(filter, one),
			methods: ({ answer }: Decide<Mail, Refusal>) => ({
				refuse: (code: number, reason = "refused") => answer(() => ({ code, reason })),
			}),
		};
	};
	return defineComponent({
		kind: "MailServer",
		name,
		role: "server",
		start: async (context: ModuleContext) => {
			const unread = new Set<Mail>(),
				sockets = new Set<Socket>(); // unread: no hook or wait has got it
			const server = createServer((socket) => {
				sockets.add(socket);
				socket.on("close", () => sockets.delete(socket)).on("error", context.fail);
				talk(socket, async (from, to, data) => {
					const [head = "", ...body] = data.split("\n\n");
					const one = { from, to, subject: /^Subject: (.*)$/im.exec(head)?.[1] ?? "", text: body.join("\n\n") };
					unread.add(one);
					const result = await context.emit(mail, one).catch(context.fail);
					if (!result || result.kind !== "pass" || result.isTaken) unread.delete(one);
					return result?.kind === "answer" ? `${result.answer.code} ${result.answer.reason}` : "250 OK";
				});
			});
			await once(server.listen(0, "127.0.0.1"), "listening");
			const address = server.address();
			return { server, sockets, unread, context, port: typeof address === "object" && address ? address.port : 0 };
		},
		stop: async ({ server, sockets, unread, context }) => {
			for (const one of unread)
				context.warn("mail/NEVER_READ", `No test has looked at the mail "${one.subject}" to ${one.to}`);
			for (const socket of sockets) socket.destroy();
			server.close();
			await once(server, "close");
		},
		stepsEnded: ({ state, warn, testCase }) => {
			for (const one of state.unread) {
				if (!asked.get(testCase.id)?.has(one.to)) continue;
				warn("mail/NOT_READ", `Nobody has looked at the mail "${one.subject}" to ${one.to}`);
				state.unread.delete(one);
			}
			asked.delete(testCase.id);
		},
		expose: (state) => ({
			get port() {
				return state().port;
			},
		}),
		steps: (make) => ({
			onMail: (filter: MailFilter) => make.on(mail, filterOf(filter, make.testCase?.id)),
			waitMail: (filter: MailFilter) => make.wait(mail, filterOf(filter, make.testCase?.id)),
		}),
	});
}
