/**
 * One adapter object can belong to several DataSource components. It connects for the first of them
 * and closes with the last one.
 */

import type { DataSourceAdapter } from "./datasource.types";

interface Sharing {
	users: Set<object>;
	opened?: Promise<void>;
}

const sharings = new WeakMap<object, Sharing>();

function sharingOf(adapter: object): Sharing {
	const sharing = sharings.get(adapter) ?? { users: new Set() };
	sharings.set(adapter, sharing);
	return sharing;
}

export async function openAdapter(adapter: DataSourceAdapter<unknown, unknown>, user: object): Promise<void> {
	const sharing = sharingOf(adapter);
	sharing.users.add(user);
	sharing.opened ??= adapter.init();
	const { opened } = sharing;
	try {
		await opened;
	} catch (error) {
		// The next one tries again
		if (sharing.opened === opened) sharing.opened = undefined;
		sharing.users.delete(user);
		throw error;
	}
}

/** Also after a failed start: an adapter of the user may have left something open */
export async function closeAdapter(adapter: DataSourceAdapter<unknown, unknown>, user: object): Promise<void> {
	const sharing = sharingOf(adapter);
	sharing.users.delete(user);
	if (sharing.users.size > 0) return;
	sharing.opened = undefined;
	await adapter.dispose();
}
