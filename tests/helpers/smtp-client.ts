import { once } from "node:events";
import { connect } from "node:net";
import { createInterface } from "node:readline";

/** What the application under test would do. Returns the code after DATA */
export async function send(port: number, to: string, subject: string, text = "hello", from = "shop@example.com") {
	const socket = connect(port, "127.0.0.1");
	const replies = createInterface({ input: socket })[Symbol.asyncIterator]();
	const next = async () => Number(String((await replies.next()).value).slice(0, 3));
	await once(socket, "connect");
	await next();
	for (const line of ["HELO app", `MAIL FROM:<${from}>`, `RCPT TO:<${to}>`, "DATA"]) {
		socket.write(`${line}\r\n`);
		await next();
	}
	socket.write(`Subject: ${subject}\r\n\r\n${text}\r\n.\r\n`);
	const code = await next();
	socket.end("QUIT\r\n");
	return code;
}
