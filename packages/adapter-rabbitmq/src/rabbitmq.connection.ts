/**
 * The connection of an adapter from the first attempt to the end.
 */

import amqplib, { type Channel, type ChannelModel } from "amqplib";
import {
	checkBoolean,
	checkOptions,
	createError,
	invalidOption,
	isObject,
	type OptionCheck,
	redactText,
	required,
} from "testurio/internal";
import type { RabbitMQAdapterConfig } from "./rabbitmq.types";

/** Limit for the connection and its handshake (ms) */
const CONNECT_LIMIT = 5000;
/** How long the end of a channel or a connection may take (ms) */
export const CLOSE_LIMIT = 500;

// ─── Options ───

const EXCHANGE_TYPES: readonly unknown[] = ["direct", "fanout", "topic", "headers"];
const URL_EXAMPLE = "amqp://user:password@localhost:5672/vhost";

const checkUrl: OptionCheck = (owner, path, value) => {
	const url = typeof value === "string" ? URL.parse(value) : null;
	if (url?.hostname && ["amqp:", "amqps:"].includes(url.protocol)) return;
	// It may hold a password that cannot be found in it
	const received = typeof value === "string" ? "another text" : value === undefined ? "undefined" : `a ${typeof value}`;
	throw createError("ERR_INVALID_OPTION", { owner, path, expected: `a URL like ${URL_EXAMPLE}`, received });
};

const checkText: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string") throw invalidOption(owner, path, "a text", value);
};

const checkExchangeType: OptionCheck = (owner, path, value) => {
	if (!EXCHANGE_TYPES.includes(value)) throw invalidOption(owner, path, `one of ${EXCHANGE_TYPES.join(", ")}`, value);
};

/** The protocol has 16 bits for such a number */
const checkShort: OptionCheck = (owner, path, value) => {
	if (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 65535) return;
	throw invalidOption(owner, path, "a whole number from 0 to 65535", value);
};

const checkObject: OptionCheck = (owner, path, value) => {
	if (!isObject(value)) throw invalidOption(owner, path, "an object", value);
};

export function checkConfig(config: unknown): void {
	const owner = "RabbitMQAdapter";
	checkOptions(owner, config, {
		url: required(checkUrl),
		exchange: checkText,
		exchangeType: checkExchangeType,
		durable: checkBoolean,
		socketOptions: checkObject,
		prefetch: checkShort,
		autoAck: checkBoolean,
		queueOptions: checkObject,
		heartbeat: checkShort,
	});
	if (isObject(config) && config.exchangeType !== undefined && !config.exchange) {
		throw invalidOption(
			owner,
			"exchange",
			"a name, because exchangeType is given",
			config.exchange,
			"name the exchange, or remove exchangeType to use queues without an exchange."
		);
	}
}

// ─── Start and end ───

export class RabbitMQConnection {
	readonly address: string;
	readonly model: Promise<ChannelModel>;
	private readonly virtualHost: string;
	private readonly secrets: string[];
	/** Destroys the socket in every state, also before the handshake has ended */
	private readonly socket = new AbortController();
	private opened?: ChannelModel;
	private hasEnded = false;
	private closing?: Promise<void>;

	constructor({ url, heartbeat, socketOptions }: RabbitMQAdapterConfig) {
		const { protocol, hostname, port, password, pathname } = new URL(url);
		this.virtualHost = decode(pathname.slice(1)) || "/";
		this.address = `${hostname}:${port || (protocol === "amqps:" ? 5671 : 5672)}`;
		this.secrets = [password, decode(password), ...credentialSecrets(socketOptions)].filter(Boolean);
		this.model = this.open(url, { heartbeat: heartbeat ?? 60, timeout: CONNECT_LIMIT, ...socketOptions });
	}

	/** Without a connection that could be used again */
	get isOver(): boolean {
		return this.hasEnded || this.closing !== undefined;
	}

	private async open(url: string, options: object): Promise<ChannelModel> {
		try {
			const model = await amqplib.connect(url, { ...options, signal: this.socket.signal });
			model.on("close", () => {
				this.hasEnded = true;
			});
			// Publishers and subscribers report the end of the connection, which always follows
			model.on("error", () => {});
			// Every publisher listens to it
			model.setMaxListeners(0);
			this.opened = model;
			return model;
		} catch (error) {
			this.hasEnded = true;
			this.socket.abort();
			if (this.closing) throw new Error("the adapter was disposed during its start");
			// amqplib does not pass on what the broker says about this
			if (/^Expected ConnectionOpenOk; got <ConnectionClose/.test(reasonOf(error))) {
				const reason = "it does not exist, or the user has no access to it";
				throw new Error(`the broker refuses the virtual host "${this.virtualHost}": ${reason}`, { cause: error });
			}
			throw this.withoutSecrets(error);
		}
	}

	/** Never rejects, and takes no longer than the limit, also when the broker does not answer */
	close(): Promise<void> {
		this.closing ??= this.end();
		return this.closing;
	}

	private async end(): Promise<void> {
		if (this.opened && !this.hasEnded) await endOf(this.opened);
		this.socket.abort();
		await this.model.catch(() => {});
	}

	/** Why something failed, without the password */
	reasonOf(error: unknown): string {
		return redactText(reasonOf(error), this.secrets);
	}

	private withoutSecrets(error: unknown): unknown {
		if (!(error instanceof Error)) return error;
		for (const name of ["message", "stack"] as const) {
			const text = error[name];
			if (!text) continue;
			const value = redactText(text, this.secrets);
			if (value !== text) Object.defineProperty(error, name, { value, configurable: true, writable: true });
		}
		return error;
	}
}

/** The password that an object of amqplib.credentials holds */
function credentialSecrets(socketOptions: unknown): string[] {
	const credentials = isObject(socketOptions) ? socketOptions.credentials : undefined;
	return isObject(credentials) && typeof credentials.password === "string" ? [credentials.password] : [];
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/** End a channel or a connection that is open. A broker that does not answer cannot hold it up for long. */
export async function endOf(model: Channel | ChannelModel): Promise<void> {
	// The answer may be missing when the connection ends first, but not the event
	const ended = new Promise<void>((resolve) => model.once("close", () => resolve()));
	const closed = (async () => model.close())().catch(() => {});
	await within(Promise.race([ended, closed]), CLOSE_LIMIT);
}

/** Wait for `work`, but not longer than `limit` ms */
export async function within(work: Promise<unknown>, limit: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, limit);
	});
	try {
		await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** Node leaves the message empty when a host has more than one address */
export function reasonOf(error: unknown): string {
	if (error instanceof AggregateError && !error.message) return error.errors.map(reasonOf).join("; ");
	return error instanceof Error ? error.message : String(error);
}
