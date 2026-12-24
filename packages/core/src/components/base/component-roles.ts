/**
 * The place of each component in a test: who has to run before whom, and who sends traffic to whom.
 */

import { createError } from "../../errors/create-error";
import type { UsageError } from "../../errors/testurio-error";
import type { Address } from "../../protocols/base/base.types";
import type { Component, ComponentRole } from "./base.types";

/** Names of the own machine; a server on one of them is reached through each of the others */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "::"]);

export function roleOf(component: Component): ComponentRole {
	if (component.role) return component.role;
	if ("isProxy" in component) return component.isProxy ? "proxy" : "server";
	return "targetAddress" in component ? "client" : "resource";
}

/** Fixed addresses only: port 0 stands for a port that is chosen at the start */
export function isSameAddress(a: Address | undefined, b: Address | undefined): boolean {
	return a !== undefined && b !== undefined && a.port !== 0 && a.port === b.port && hostKey(a) === hostKey(b);
}

function hostKey({ host }: Address): string {
	const name = host.toLowerCase();
	return LOCAL_HOSTS.has(name) ? "localhost" : name;
}

/**
 * Groups of components in the order of their start. Those of one group start at the same time.
 *
 * Resources come first and one by one, because others may need them; then servers, proxies from the
 * backend to the front, and clients.
 */
export function startGroups(components: Iterable<Component>): Component[][] {
	const all = [...components];
	const withRole = (role: ComponentRole) => all.filter((component) => roleOf(component) === role);
	const proxies = withRole("proxy");
	const depths = new Map(proxies.map((proxy) => [proxy, routeOf(proxy, proxies).length]));
	const levels = [...new Set(depths.values())].sort((a, b) => a - b);
	return [
		...withRole("resource").map((resource) => [resource]),
		withRole("server"),
		...levels.map((level) => proxies.filter((proxy) => depths.get(proxy) === level)),
		withRole("client"),
	].filter((group) => group.length > 0);
}

/** Groups in the order of the stop: the users of a component stop before it, equal roles at the same time */
export function stopGroups(components: Iterable<Component>): Component[][] {
	const all = [...components];
	const resources = all.filter((component) => roleOf(component) === "resource");
	const others = startGroups(all.filter((component) => roleOf(component) !== "resource")).reverse();
	return resources.length > 0 ? [...others, resources] : others;
}

/** The proxies that a message to `first` passes; one that was passed before ends the list */
function routeOf(first: Component, proxies: readonly Component[]): Component[] {
	const route: Component[] = [];
	for (let proxy: Component | undefined = first; proxy; proxy = nextProxy(proxy, proxies)) {
		const isRing = route.includes(proxy);
		route.push(proxy);
		if (isRing) break;
	}
	return route;
}

function nextProxy(proxy: Component, proxies: readonly Component[]): Component | undefined {
	const target = proxy.getAddresses?.().target;
	return proxies.find((other) => isSameAddress(target, other.getAddresses?.().listen));
}

/** ERR_PROXY_LOOP when the traffic of a proxy would come back to it */
export function findProxyLoop(components: Iterable<Component>): UsageError | undefined {
	const proxies = [...components].filter((component) => roleOf(component) === "proxy");
	for (const proxy of proxies) {
		const route = routeOf(proxy, proxies);
		if (route.length < 2 || route.at(-1) !== proxy) continue;
		const ring = route.map((member) => `${member.name} (${formatAddress(member.getAddresses?.().listen)})`);
		return createError("ERR_PROXY_LOOP", { component: proxy.name, ring: ring.join(" -> ") });
	}
	return undefined;
}

export function formatAddress(address: Address): string;
export function formatAddress(address: Address | undefined): string | undefined;
export function formatAddress(address: Address | undefined): string | undefined {
	return address && `${address.host.includes(":") ? `[${address.host}]` : address.host}:${address.port}`;
}
