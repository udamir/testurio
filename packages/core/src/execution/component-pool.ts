/**
 * Starts and stops the components of one run, and keeps two runs from using the same one.
 */

import type { Component } from "../components/base/base.types";
import {
	formatAddress,
	isKept,
	isSameAddress,
	lifetimeOf,
	startGroups,
	stopGroups,
} from "../components/base/component-roles";
import { createError } from "../errors/create-error";
import { addPlace } from "../errors/place";
import { TesturioError } from "../errors/testurio-error";
import { toError } from "../utils";
import { keptComponents, startKept, stopOfKept } from "./kept-components";
import { asReason, describeError, stopError } from "./test-failure";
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

	/**
	 * @param stopTimeout - Limit for the stop of one component (ms), 0: no limit
	 * @param checkKept - Asked before a component with lifetime "run" starts. The error that it returns fails the start.
	 */
	constructor(
		private readonly scenario: string,
		private readonly stopTimeout: number,
		private readonly checkKept?: (component: Component) => Error | undefined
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
			this.checkLifetimes(component);
			this.use(component, component);
			for (const object of component.getResources?.() ?? []) this.useResource(component, object);
			entry = { component, users: 0 };
			this.entries.set(component, entry);
		}
		return entry;
	}

	/** The first component of an adapter to end would close it for the others */
	private checkLifetimes(component: Component): void {
		const objects = component.getResources?.() ?? [];
		const lifetime = lifetimeOf(component);
		const other = [...this.entries.keys(), ...keptComponents()].find(
			(candidate) =>
				lifetimeOf(candidate) !== lifetime && candidate.getResources?.().some((object) => objects.includes(object))
		);
		if (!other) return;
		throw createError("ERR_INVALID_OPTION", {
			owner: `${component.kind} "${component.name}"`,
			path: "lifetime",
			expected: `"${lifetimeOf(other)}", as ${other.kind} "${other.name}" with the same adapter has it`,
			received: `"${lifetime}"`,
			hint: "use the same lifetime for both.",
		});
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
		const start = async () => {
			const refusal = component.lifetime === "run" ? this.checkKept?.(component) : undefined;
			if (refusal) throw refusal;
			// Left by an earlier run
			if (component.getState() === "error") await this.limited(() => component.stop()).catch(() => {});
			await component.start();
		};
		entry.work = isKept(component) ? startKept(component, this.stopTimeout, start) : start();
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
		const listensThere = (candidate: Component) =>
			candidate !== component && isSameAddress(address, candidate.getAddresses?.().listen);
		const kept = keptComponents().find((candidate) => listensThere(candidate) && !this.entries.has(candidate));
		if (kept) {
			const { kind, name, lifetime } = kept;
			return `${kind} "${name}" with lifetime "${lifetime}" still listens there. Define it once, in a file that all test files import.`;
		}
		const other = [...this.entries.keys()].find(listensThere);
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
				const isRunning = isKept(component) && (await this.release(component, work));
				if (isRunning) return;
				await work.catch(() => {});
				await component.stop();
			});
		} catch (error) {
			// Its start has reported the reason
			return startFailed ? undefined : stopError(component, error);
		}
		return undefined;
	}

	/** A kept component runs on, without anything of this scenario. Returns whether it runs. */
	private async release(component: Component, work: Promise<void>): Promise<boolean> {
		await component.clearHooks();
		component.clearUnhandledErrors?.();
		await work.catch(() => {});
		await stopOfKept(component);
		return component.isStarted();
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
