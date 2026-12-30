/**
 * Pages and a shop for the tests of @testurio/browser, all served on this computer.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { Browser, type BrowserOptions, definePage, role } from "@testurio/browser";
import { type HttpHeaders, HttpProtocol, type HttpProtocolOptions, Server } from "testurio";
import { WebSocketServer } from "ws";

/** The installed Chrome. The jobs of CI install Chromium of Playwright and set PLAYWRIGHT_CHROMIUM=1. */
export const LAUNCH = process.env.PLAYWRIGHT_CHROMIUM ? {} : { channel: "chrome" };

export const FILES = path.resolve(import.meta.dirname, "../../temp/browser-files", String(process.pid));

export const LOCAL = { host: "localhost", port: 0 };

export interface Site {
	port: number;
	/** What has arrived, in order */
	seen: Array<{ url: string; headers: IncomingMessage["headers"] }>;
	stop(): Promise<void>;
}

type Answer = string | ((request: IncomingMessage, response: ServerResponse, body: string) => unknown);

/** A text is a page, an unknown path gets "ok" */
export async function startSite(answers: Record<string, Answer>): Promise<Site> {
	const seen: Site["seen"] = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const part of request.setEncoding("utf8")) body += part;
		const { url = "/", headers } = request;
		seen.push({ url, headers });
		const { pathname } = new URL(url, "http://localhost");
		const answer = answers[pathname] ?? answers["*"] ?? "ok";
		if (typeof answer === "function") {
			answer(request, response, body);
			return;
		}
		const cors = { "access-control-allow-origin": headers.origin ?? "*", "access-control-allow-credentials": "true" };
		response.writeHead(200, { "content-type": "text/html", ...cors }).end(answer);
	});
	const sockets = new WebSocketServer({ server, path: "/ws" });
	sockets.on("connection", (socket) => socket.on("message", (data) => socket.send(`echo ${data}`)));
	await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
	const address = server.address();
	return {
		port: typeof address === "object" && address ? address.port : 0,
		seen,
		stop: async () => {
			for (const client of sockets.clients) client.terminate();
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		},
	};
}

// ─── The shop: its page calls its API, which calls a payment service ───

const html = (body: string, script = "") =>
	`<!doctype html><title>Shop</title><link rel=icon href="data:,">${body}<script>${script}</script>`;

const CHECKOUT = html(
	`<label>Amount <input id=amount></label><button id=pay>Pay</button><p id=status>new</p><p id=user></p>
	<ul id=orders><li data-testid=row-P-0>old</li></ul><p id=count>0</p>
	<button id=remove>Remove</button><p id=removed>no</p><button id=crash>Crash</button><a href="/leave">Out</a>`,
	`const show = (text) => { document.getElementById("status").textContent = text; };
	user.textContent = (document.cookie.match(/sid=(\\w+)/) || [])[1] + " " + localStorage.getItem("theme");
	setInterval(() => { count.textContent = Number(count.textContent) + 1; }, 50);
	remove.onclick = () => { removed.textContent = confirm("Remove it?") ? "yes" : "no"; };
	crash.onclick = () => { null.boom; };
	pay.onclick = async () => {
		show("paying");
		const body = JSON.stringify({ amount: Number(amount.value) });
		const answer = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body });
		const order = await answer.json();
		if (!answer.ok) return show("Refused: " + order.error);
		const row = document.createElement("li");
		row.dataset.testid = "row-" + order.id;
		row.textContent = "order " + order.id;
		orders.append(row);
		show("Paid " + order.id);
		history.pushState({}, "", "/orders/" + order.id);
	};`
);
const LOGIN = html(
	"<label>User <input id=user></label><label>Password <input id=password type=password></label><button id=go>Sign in</button>",
	`go.onclick = () => {
		document.cookie = "sid=" + document.getElementById("user").value;
		localStorage.setItem("theme", "dark");
		location.href = "/";
	};`
);
const LIVE = html(
	"<p id=ws>-</p><p id=sse>-</p>",
	`const socket = new WebSocket(location.origin.replace("http", "ws") + "/ws?token=abcdef123");
	socket.onopen = () => { ws.textContent = "open"; socket.send("hello"); };
	socket.onmessage = ({ data }) => { ws.textContent = data; };
	socket.onerror = () => { ws.textContent = "failed"; };
	new EventSource("/events?token=abcdef123").onmessage = ({ data }) => { sse.textContent = data; };`
);

export interface ShopOptions {
	paymentPort: () => number;
	onPaid?: (order: { id: string; amount: number }) => Promise<void>;
}

export function startShop({ paymentPort, onPaid }: ShopOptions): Promise<Site> {
	const json = (response: ServerResponse, code: number, body: unknown) =>
		response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
	return startSite({
		"*": CHECKOUT,
		"/login": LOGIN,
		"/live": LIVE,
		"/events": (_, response) => {
			response.writeHead(200, { "content-type": "text/event-stream" }).write("data: first\n\n");
		},
		"/leave": ({ headers }, response) => response.writeHead(302, { location: `http://${headers.host}/` }).end(),
		"/api/orders": async (_, response, body) => {
			const { amount } = JSON.parse(body);
			const answer = await fetch(`http://localhost:${paymentPort()}/charge`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ amount }),
			});
			const { paymentId, error } = await answer.json();
			if (!answer.ok) return json(response, 402, { error });
			await onPaid?.({ id: paymentId, amount });
			return json(response, 201, { id: paymentId });
		},
	});
}

export interface ShopApi {
	createOrder: {
		request: { method: "POST"; path: "/api/orders"; headers?: HttpHeaders; body: { amount: number } };
		response: { code: 201; body: { id: string } };
	};
	leave: {
		request: { method: "GET"; path: "/leave" };
		response: { code: 302; headers?: HttpHeaders; body?: string };
	};
	poll: { request: { method: "GET"; path: "/api/poll"; headers?: HttpHeaders }; response: { code: 200 } };
	send: { request: { method: "POST"; path: "/api/send"; headers?: HttpHeaders }; response: { code: 200 } };
}

export interface PaymentApi {
	charge: {
		request: { method: "POST"; path: "/charge"; body: { amount: number } };
		response: { code: 200; body: { paymentId: string } } | { code: 402; body: { error: string } };
	};
}

export const createOrder = { method: "POST", path: "/api/orders" } as const;
export const charge = { method: "POST", path: "/charge" } as const;
export const poll = { method: "GET", path: "/api/poll" } as const;

export const newPayment = () =>
	new Server("payment", { protocol: new HttpProtocol<PaymentApi>(), listenAddress: LOCAL });

/** A proxy before the site */
export const newGateway = (port: () => number, name = "gateway", options: HttpProtocolOptions<ShopApi> = {}) =>
	new Server(name, {
		protocol: new HttpProtocol<ShopApi>(options),
		listenAddress: LOCAL,
		targetAddress: () => ({ host: "localhost", port: port() }),
	});

/** Its page is that of `target`: a site, or a proxy before it */
export const newBrowser = (
	target: () => { port: number },
	{ launch, ...options }: Partial<BrowserOptions> = {},
	name = "ui"
) =>
	new Browser(name, {
		targetAddress: () => ({ host: "localhost", port: target().port }),
		// Less than the 30 s of a test, so that a browser that hangs at its start is named
		launch: { timeout: 20_000, ...LAUNCH, ...launch },
		timeout: 3000,
		outputDir: FILES,
		...options,
	});

export const checkout = definePage({
	path: "/",
	elements: {
		amount: (page) => page.getByLabel("Amount"),
		pay: role("button", { name: "Pay" }),
		status: (page) => page.locator("#status"),
		user: (page) => page.locator("#user"),
		count: (page) => page.locator("#count"),
		remove: role("button", { name: "Remove" }),
		removed: (page) => page.locator("#removed"),
		crash: role("button", { name: "Crash" }),
		out: role("link", { name: "Out" }),
		anyButton: (page) => page.locator("button"),
		row: (page, id: string) => page.getByTestId(`row-${id}`),
		missing: (page) => page.locator("#missing"),
	},
});

export const login = definePage({
	path: "/login",
	elements: {
		user: (page) => page.getByLabel("User"),
		password: (page) => page.getByLabel("Password"),
		signIn: role("button", { name: "Sign in" }),
	},
});

export const live = definePage({
	path: "/live",
	elements: { ws: (page) => page.locator("#ws"), sse: (page) => page.locator("#sse") },
});
