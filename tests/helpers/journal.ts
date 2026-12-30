/**
 * A component of testurio/extend beside a browser: it hears of the orders of a shop, and attaches its log when a test
 * case fails.
 */

import type { Lifetime } from "testurio";
import { defineComponent, event } from "testurio/extend";
import { textFile } from "./file-box";

export interface Order {
	id: string;
	amount: number;
}

interface JournalOptions {
	/** Folder of its files */
	folder: string;
	lifetime?: Lifetime;
	/** Hears of each call */
	note?: (call: string) => void;
}

export function newJournal({ folder, lifetime, note = () => {} }: JournalOptions) {
	const order = event<Order>("order");
	const listeners = new Set<(paid: Order) => void>();
	const left = new Set<object>();
	const component = defineComponent({
		kind: "Journal",
		name: "journal",
		role: "resource",
		lifetime,
		start: ({ emit, fail }) => {
			note("start journal");
			const listener = (paid: Order) => {
				emit(order, paid).catch(fail);
			};
			listeners.add(listener);
			return listener;
		},
		stop: (listener) => {
			note("stop journal");
			listeners.delete(listener);
		},
		resume: () => note("resume journal"),
		testCase: { open: () => note("open part"), close: () => note("close part") },
		steps: (make) => ({
			waitOrder: (amount: number) => make.wait(order, { matcher: (paid) => paid.amount === amount }),
			write: (text: string) =>
				make.action(text, async ({ own }) => {
					await own();
					note(`write ${text}`);
				}),
			save: (name: string) =>
				make.action(name, ({ attach }) => attach({ ...textFile(folder, `${name}.txt`), name: `Saved ${name}` })),
			failLater: () =>
				make.action(({ fail }) => {
					setTimeout(() => fail(new Error("the journal is full")), 20);
				}),
			breaks: () =>
				make.action(() => {
					throw new Error("the journal is closed");
				}),
			hangs: () =>
				make.action(async ({ own }) => {
					await own();
					note("hangs");
					await new Promise(() => {});
				}),
			warns: () => make.action(({ warn }) => warn("journal/SHORT", "one page is left.")),
			/** A finding that nobody knows before the end */
			leave: () => make.action(async ({ state }) => void left.add(state)),
		}),
		testCaseFailed: ({ attach }) => attach({ ...textFile(folder, "journal.txt"), name: "Journal" }),
		stepsEnded: ({ state, warn }) => {
			if (left.delete(state)) warn("journal/LEFT", "nobody has read it.");
		},
	});
	return {
		component,
		tell: (paid: Order) => {
			for (const listener of listeners) listener(paid);
		},
	};
}
