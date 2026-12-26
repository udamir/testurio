/**
 * Starts and stops the components of one run, and keeps two runs from using the same one.
 */

import type { Component } from "../components/base/base.types";
import { formatAddress, isSameAddress, startGroups, stopGroups } from "../components/base/component-roles";
import { createError } from "../errors/create-error";
import { addPlace } from "../errors/place";
import { TesturioError } from "../errors/testurio-error";
import { toError } from "../utils";
import { describeError, plainMessage } from "./test-failure";
import { type Deadline, withLimit } from "./time-limit";

/** Runs that use a component or an adapter, by the object */
const usersOf = new WeakMap<object, Set<ComponentPool>>();

interface Entry {
	component: Component;
	/** Test cases that hold it */
	users: number;
	starting?: Promise<void>;
	/** The start of the component itself, which may go on after `starting` */
	work?: Promise<void>;
	startFailed?: boolean;
	stopping?: Promise<Error | undefined>;
}

interface Resource {
	object: object;
	component: Component;
}

export class ComponentPool {
	private readonly entries = new Map<Component, Entry>();
	private readonly resources = new Map<object, Resource>();

	/** @param stopTimeout - Limit for the stop of one component (ms), 0: no limit */
	constructor(
		private readonly scenario: string,
		private readonly stopTimeout: number
	) {}

	/** Take components for this run, before any of them starts */
	claim(components: Iterable<Component>): void {
		for (const component of components) this.entry(component);
	}

	/**
	 * Start components that stay until the end of the run. Those of a later group do not start after an error.
	 *
	 * @param deadline - Its end is an error of every component that has not started until then
	 */
	async start(components: Iterable<Component>, deadline: Deadline): Promise<Error[]> {
		for (const group of startGroups(components)) {
			const outcomes = await Promise.allSettled(
				group.map((component) => this.startOnce(this.entry(component), deadline))
			);
			const failed = outcomes.filter((outcome) => outcome.status === "rejected");
			if (failed.length > 0) return failed.map(({ reason }) => toError(reason));
		}
		return [];
	}

	/** Components of one test case. Parallel test cases that use the same one share it. */
	lease(): ComponentLease {
		const held: Entry[] = [];
		let isOver = false;
		return {
			start: async (components) => {
				for (const group of startGroups(components)) {
					if (isOver) return;
					const outcomes = await Promise.allSettled(
						group.map(async (component) => {
							// Another test case may be stopping it
							for (let entry = this.entries.get(component); entry?.stopping; entry = this.entries.get(component)) {
								await entry.stopping;
							}
							if (isOver) return;
							const entry = this.entry(component);
							entry.users++;
							held.push(entry);
							await this.startOnce(entry);
						})
					);
					const failed = outcomes.find((outcome) => outcome.status === "rejected");
					if (failed) throw failed.reason;
				}
			},
			end: async () => {
				isOver = true;
				const unused = held.filter((entry) => --entry.users === 0).map(({ component }) => component);
				return this.stop(unused);
			},
		};
	}

	/** Stop everything that is left, then dispose the adapters */
	async end(): Promise<Error[]> {
		const errors = await this.stop(this.entries.keys());
		const outcomes = await Promise.all([...this.resources.values()].map((resource) => this.dispose(resource)));
		this.resources.clear();
		return [...errors, ...outcomes.filter((error) => error !== undefined)];
	}

	private async stop(components: Iterable<Component>): Promise<Error[]> {
		const errors: Error[] = [];
		for (const group of stopGroups(components)) {
			const outcomes = await Promise.all(group.map((component) => this.stopOnce(this.entry(component))));
			errors.push(...outcomes.filter((error) => error !== undefined));
		}
		return errors;
	}

	private entry(component: Component): Entry {
		let entry = this.entries.get(component);
		if (!entry) {
			this.use(component, component);
			for (const object of component.getResources?.() ?? []) this.useResource(component, object);
			entry = { component, users: 0 };
			this.entries.set(component, entry);
		}
		return entry;
	}

	private useResource(component: Component, object: object): void {
		if (this.resources.has(object)) return;
		if (isAdapter(object) && !hasDispose(object)) {
			throw createError("ERR_INVALID_OPTION", {
				owner: `${component.kind} "${component.name}"`,
				path: "adapter.dispose",
				expected: "a function that closes all connections",
				received: "undefined",
			});
		}
		this.use(object, component);
		this.resources.set(object, { object, component });
	}

	private use(object: object, component: Component): void {
		const users = usersOf.get(object) ?? new Set();
		const [other] = [...users].filter((user) => user !== this);
		if (other && !isShared(object)) {
			throw createError("ERR_COMPONENT_IN_USE", {
				componentType: object === component ? component.kind : `The adapter of ${component.kind}`,
				component: component.name,
				scenario: this.scenario,
				otherScenario: other.scenario,
			});
		}
		users.add(this);
		usersOf.set(object, users);
	}

	// ─── Start ───

	private startOnce(entry: Entry, deadline?: Deadline): Promise<void> {
		entry.starting ??= this.startOne(entry, deadline);
		return entry.starting;
	}

	private async startOne(entry: Entry, deadline?: Deadline): Promise<void> {
		const { component } = entry;
		entry.work = (async () => {
			// Left by an earlier run
			if (component.getState() === "error") await this.limited(() => component.stop()).catch(() => {});
			await component.start();
		})();
		try {
			await (deadline ? deadline.race(() => entry.work) : entry.work);
		} catch (error) {
			entry.startFailed = true;
			throw this.startError(component, error);
		}
	}

	private startError(component: Component, thrown: unknown): Error {
		const { name, kind } = component;
		// An adapter does not know its component and who else uses the address
		const isOfAdapter =
			thrown instanceof TesturioError && thrown.code === "ERR_COMPONENT_START" && !thrown.details.component;
		const { address, reason, hint } = isOfAdapter ? thrown.details : {};
		const cause = isOfAdapter ? (thrown.cause ?? thrown) : thrown;
		if (cause instanceof TesturioError) return addPlace(cause, { component: name, componentType: kind });
		const { listen, target } = component.getAddresses?.() ?? {};
		const { error } = describeError(cause);
		return createError(
			"ERR_COMPONENT_START",
			{
				component: name,
				componentType: kind,
				address: formatAddress(listen ?? target) ?? address,
				reason: reason ?? asReason(error),
				hint: error.message.includes("EADDRINUSE") ? this.portHint(component) : hint,
			},
			{ cause }
		);
	}

	private portHint(component: Component): string {
		const address = component.getAddresses?.().listen;
		const other = [...this.entries.keys()].find(
			(candidate) => candidate !== component && isSameAddress(address, candidate.getAddresses?.().listen)
		);
		return other
			? `${other.kind} "${other.name}" of this scenario listens there, give each its own port.`
			: "stop the process that uses the port, or listen on port 0 to get a free one.";
	}

	// ─── Stop ───

	private stopOnce(entry: Entry): Promise<Error | undefined> {
		entry.stopping ??= this.stopOne(entry).finally(() => {
			this.entries.delete(entry.component);
			usersOf.get(entry.component)?.delete(this);
		});
		return entry.stopping;
	}

	private async stopOne({ component, work, startFailed }: Entry): Promise<Error | undefined> {
		if (!work) {
			// Hooks of init() are there already
			await this.limited(async () => component.clearHooks()).catch(() => {});
			return undefined;
		}
		try {
			await this.limited(async () => {
				await work.catch(() => {});
				await component.stop();
			});
		} catch (error) {
			// Its start has reported the reason
			return startFailed ? undefined : stopError(component, error);
		}
		return undefined;
	}

	/** Unless another run shares the adapter */
	private async dispose({ object, component }: Resource): Promise<Error | undefined> {
		const users = usersOf.get(object);
		users?.delete(this);
		// A DataSource disposes its adapter when it stops, as it connects it when it starts
		if (users?.size || "init" in object || !hasDispose(object)) return undefined;
		try {
			await this.limited(async () => {
				await object.dispose();
			});
			return undefined;
		} catch (error) {
			return stopError(component, error);
		}
	}

	private limited(work: () => Promise<void>): Promise<void> {
		const limit = this.stopTimeout;
		return withLimit(work(), limit, () => new Error(`no answer within ${limit} ms`));
	}
}

export interface ComponentLease {
	/** Rejects with the first error; `end()` is needed then as well */
	start(components: Iterable<Component>): Promise<void>;
	/** Stops what no other test case uses */
	end(): Promise<Error[]>;
}

function stopError(component: Component, cause: unknown): Error {
	const { error } = describeError(cause);
	if (error instanceof TesturioError && error.code === "ERR_COMPONENT_STOP") return error;
	const details = { component: component.name, componentType: component.kind, reason: asReason(error) };
	return createError("ERR_COMPONENT_STOP", details, { cause });
}

/** The text ends with a full stop already */
function asReason(error: Error): string {
	return plainMessage(error).replace(/\.$/, "");
}

function isAdapter(object: object): boolean {
	return "getClient" in object || isShared(object);
}

/** Adapters of message queues make their own connection for each publisher and subscriber */
function isShared(object: object): boolean {
	return "createPublisher" in object && "createSubscriber" in object;
}

function hasDispose(object: object): object is { dispose: () => unknown } {
	return "dispose" in object && typeof object.dispose === "function";
}
