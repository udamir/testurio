/**
 * Clients that know nothing of the tests: they use a proxy or a server for as long as they run.
 */

import { onTestFinished } from "vitest";
import { call } from "./http-peers";
import { openSocket } from "./ws-peers";

export interface OutsideClient {
	/** Answers until now */
	count: () => number;
	/** What went wrong: refused requests, other codes than 200, a closed connection */
	failures: string[];
	/** Resolves when it has got `more` further answers, or when something went wrong */
	answers: (more?: number) => Promise<void>;
	/** The answers and failures after this call do not count */
	end: () => Promise<void>;
}

function follow(step: () => Promise<void>, close: () => void): OutsideClient {
	const failures: string[] = [];
	let count = 0;
	let isOver = false;
	const loop = (async () => {
		while (!isOver && failures.length < 10) {
			try {
				await step();
				if (!isOver) count++;
			} catch (error) {
				if (!isOver) failures.push(String(error));
			}
		}
	})();
	const end = async () => {
		isOver = true;
		close();
		await loop;
	};
	onTestFinished(end);
	return {
		count: () => count,
		failures,
		answers: async (more = 3) => {
			const goal = count + more;
			while (count < goal && failures.length === 0) await new Promise((done) => setTimeout(done, 2));
		},
		end,
	};
}

/** One GET after the other, each on its own connection */
export function followHttp(port: number, path: string): OutsideClient {
	return follow(
		async () => {
			const { status } = await call({ port, path });
			if (status !== 200) throw new Error(`answer ${status}`);
		},
		() => {}
	);
}

/** One WebSocket connection. It sends `ping` and waits for `pong`. */
export async function followSocket(port: number): Promise<OutsideClient> {
	const socket = await openSocket(port);
	let answered = () => {};
	let broke = (_: Error) => {};
	socket.on("message", () => answered());
	socket.on("close", (code) => broke(new Error(`closed with ${code}`)));
	return follow(
		() =>
			new Promise((resolve, reject) => {
				answered = resolve;
				broke = reject;
				if (socket.readyState !== socket.OPEN) reject(new Error("not open"));
				socket.send(JSON.stringify({ type: "ping", payload: { n: -1 } }));
			}),
		() => socket.terminate()
	);
}

/** Counts how often a component starts and stops from now on */
export function watchLife(component: { start(): Promise<void>; stop(): Promise<void> }): {
	starts: number;
	stops: number;
} {
	const life = { starts: 0, stops: 0 };
	const [start, stop] = [component.start.bind(component), component.stop.bind(component)];
	component.start = async () => {
		await start();
		life.starts++;
	};
	component.stop = async () => {
		await stop();
		life.stops++;
	};
	return life;
}
