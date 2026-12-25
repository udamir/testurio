/**
 * An asynchronous protocol without a network: any value as frame, a context, an address, and connections
 * that the server sees later than the client.
 */

import type {
	Address,
	ClientProtocolConfig,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncProtocol,
	IAsyncServerAdapter,
	Message,
	ServerProtocolConfig,
} from "testurio";
import { BaseAsyncProtocol } from "testurio";
import type { AsyncService } from "./async-pairs";

export interface MemoryParams {
	name?: string;
}

export interface MemoryOptions {
	/** Time until the server sees a new connection (ms) */
	acceptDelay?: number;
	/** Connections of the server have no context */
	withoutContext?: boolean;
	timeout?: number;
}

const servers = new Map<number, MemoryServer>();
/** Nothing really listens on them */
let lastPort = 60_000;
let lastId = 0;

/** One end of a connection */
export class MemoryConnection implements IAsyncClientAdapter<MemoryParams> {
	readonly id = `memory-${++lastId}`;
	isConnected = true;
	/** Everything that the component sent */
	readonly sent: Message[] = [];
	private peer?: MemoryConnection;
	private readonly early: unknown[] = [];
	private messageHandler?: (message: Message) => void;
	private closeHandler?: (reason?: DisconnectReason) => void;

	constructor(readonly context?: MemoryParams) {}

	static pair(context?: MemoryParams): [MemoryConnection, MemoryConnection] {
		const ends: [MemoryConnection, MemoryConnection] = [new MemoryConnection(), new MemoryConnection(context)];
		[ends[0].peer, ends[1].peer] = [ends[1], ends[0]];
		return ends;
	}

	async send(message: Message): Promise<void> {
		if (!this.isConnected) throw new Error("memory connection is closed");
		this.sent.push(message);
		this.deliver(message);
	}

	/** Give any value to the other end, as a codec may return it */
	deliver(value: unknown): void {
		setImmediate(() => this.peer?.receive(value));
	}

	private receive(value: unknown): void {
		if (this.messageHandler) this.messageHandler(value as Message);
		else this.early.push(value);
	}

	async close(reason?: DisconnectReason): Promise<void> {
		if (!this.isConnected) return;
		this.isConnected = false;
		setImmediate(() => {
			this.peer?.end(reason);
			this.closeHandler?.(reason);
		});
	}

	private end(reason?: DisconnectReason): void {
		if (!this.isConnected) return;
		this.isConnected = false;
		this.closeHandler?.(reason);
	}

	onMessage(handler: (message: Message) => void): void {
		this.messageHandler = handler;
		for (const value of this.early.splice(0)) handler(value as Message);
	}

	onClose(handler: (reason?: DisconnectReason) => void): void {
		this.closeHandler = handler;
	}

	onError(): void {}
}

class MemoryServer implements IAsyncServerAdapter {
	accept?: (connection: IAsyncClientAdapter) => void;

	constructor(readonly address: Address) {
		servers.set(address.port, this);
	}

	onConnection(handler: (connection: IAsyncClientAdapter) => void): void {
		this.accept = handler;
	}

	async stop(): Promise<void> {
		servers.delete(this.address.port);
	}
}

export class MemoryProtocol
	extends BaseAsyncProtocol<AsyncService, MemoryParams>
	implements IAsyncProtocol<AsyncService, MemoryParams>
{
	readonly type = "memory";

	constructor(private readonly options: MemoryOptions = {}) {
		super();
	}

	getOptions(): MemoryOptions {
		return this.options;
	}

	async createServer({ listenAddress }: ServerProtocolConfig): Promise<IAsyncServerAdapter> {
		return new MemoryServer({ host: listenAddress.host, port: listenAddress.port || ++lastPort });
	}

	async createClient({ targetAddress, connectParams }: ClientProtocolConfig): Promise<IAsyncClientAdapter> {
		const server = servers.get(targetAddress.port);
		if (!server) throw new Error(`nobody listens on ${targetAddress.port}`);
		const { acceptDelay, withoutContext } = this.options;
		const [client, accepted] = MemoryConnection.pair(
			withoutContext ? undefined : ((connectParams as MemoryParams) ?? {})
		);
		if (acceptDelay === undefined) server.accept?.(accepted);
		else setTimeout(() => server.accept?.(accepted), acceptDelay);
		return client;
	}
}
