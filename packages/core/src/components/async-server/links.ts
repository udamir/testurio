/**
 * Names that test cases give to connections.
 */

import { setImmediate } from "node:timers/promises";
import { createError } from "../../errors/create-error";
import { withLimit } from "../../execution/time-limit";
import { createDeferred } from "../../utils";
import type { Step } from "../base/step.types";
import type { ServerConnection } from "./server-connection";

/** Every test case has its own names, and sees those of init() (undefined) as well */
export class Links {
	private readonly scopes = new Map<string | undefined, Map<string, ServerConnection>>();
	private changed = createDeferred<void>();

	constructor(private readonly server: string) {}

	get(linkId: string, testCaseId: string | undefined): ServerConnection | undefined {
		return this.scopes.get(testCaseId)?.get(linkId) ?? this.scopes.get(undefined)?.get(linkId);
	}

	/** A name can go to a new connection when the first one has ended */
	set(linkId: string, testCaseId: string | undefined, connection: ServerConnection): void {
		const links = this.scopes.get(testCaseId) ?? new Map<string, ServerConnection>();
		this.scopes.set(testCaseId, links);
		const other = links.get(linkId);
		if (other && other !== connection && other.isOpen) throw this.duplicate(linkId);
		links.set(linkId, connection);
		connection.owner ??= testCaseId;
		this.noteChange();
	}

	duplicate(linkId: string): Error {
		return createError("ERR_LINK_DUPLICATE", { component: this.server, linkId });
	}

	unknown(linkId: string, links: Iterable<string>): Error {
		const names = [...links];
		return createError("ERR_LINK_UNKNOWN", {
			component: this.server,
			linkId,
			links: names.length > 0 ? names : "none",
		});
	}

	/** Wait until `find` has a result, but not longer than `limit` ms if it is set. It is asked after every change. */
	async wait<T>(find: () => T | undefined, limit: number | undefined): Promise<T | undefined> {
		let isOver = false;
		const search = async () => {
			for (let found = find(); !isOver; found = find()) {
				if (found !== undefined) return found;
				await this.changed.promise;
			}
			return undefined;
		};
		try {
			return await withLimit(search(), limit, () => new Error("not found"));
		} catch {
			// After a pause of the whole process the timer is called before what has arrived in the meantime
			await setImmediate();
			return find();
		} finally {
			isOver = true;
		}
	}

	/** Something that `wait()` may look for has changed */
	noteChange(): void {
		this.changed.resolve();
		this.changed = createDeferred();
	}

	delete(testCaseId: string): void {
		this.scopes.delete(testCaseId);
	}

	clear(): void {
		this.scopes.clear();
	}
}

/** Names that a step gives to a connection */
export function declaredLinks({ type, params, handlers }: Step): string[] {
	const own = type === "onConnection" || type === "waitConnection" ? [linkOf(params)] : [];
	const ofHandlers = handlers.filter((handler) => handler.type === "link").map((handler) => linkOf(handler.params));
	return [...own, ...ofHandlers].filter((linkId) => linkId !== undefined);
}

/** The name that a step needs */
export function usedLink({ type, params }: Step): string | undefined {
	return type === "onConnection" || type === "waitConnection" ? undefined : linkOf(params);
}

export function linkOf(params: unknown): string | undefined {
	const { linkId } = Object(params) as { linkId?: unknown };
	return typeof linkId === "string" ? linkId : undefined;
}
