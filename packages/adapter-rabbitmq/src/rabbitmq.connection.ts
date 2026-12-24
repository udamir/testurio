/**
 * The connection of an adapter from the first attempt to the end.
 */

import amqplib, { type Channel, type ChannelModel } from "amqplib";
import {
	checkBoolean,
	checkObject,
	checkOptions,
	checkText,
	createError,
	driverText,
	hideSecrets,
	invalidOption,
	isObject,
	type OptionCheck,
	required,
	secretsOf,
	withLimit,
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

const checkExchangeType: OptionCheck = (owner, path, value) => {
	if (!EXCHANGE_TYPES.includes(value)) throw invalidOption(owner, path, `one of ${EXCHANGE_TYPES.join(", ")}`, value);
};

/** The protocol has 16 bits for such a number */
const checkShort: OptionCheck = (owner, path, value) => {
	if (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 65535) return;
	throw invalidOption(owner, path, "a whole number from 0 to 65535", value);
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

	constructor(config: RabbitMQAdapterConfig) {
		const { heartbeat, socketOptions } = config;
		const url = new URL(config.url);
		const { protocol, hostname, port, pathname } = url;
		this.virtualHost = decode(pathname.slice(1)) || "/";
		this.address = `${hostname}:${port || (protocol === "amqps:" ? 5671 : 5672)}`;
		this.secrets = secretsOf(config);
		// amqplib reads it only from the URL
		if (heartbeat !== undefined) url.searchParams.set("heartbeat", String(heartbeat));
		this.model = this.open(url.href, { timeout: CONNECT_LIMIT, ...socketOptions });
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
			if (/^Expected ConnectionOpenOk; got <ConnectionClose/.test(driverText(error))) {
				const reason = "it does not exist, or the user has no access to it";
				throw new Error(`the broker refuses the virtual host "${this.virtualHost}": ${reason}`, { cause: error });
			}
			throw hideSecrets(error, this.secrets);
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
		return driverText(hideSecrets(error, this.secrets));
	}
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
	await withLimit(Promise.race([ended, closed]), CLOSE_LIMIT, () => new Error("still open")).catch(() => {});
}
