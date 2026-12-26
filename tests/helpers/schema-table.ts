/**
 * Which schema checks a message when the names of a test case are patterns: table S of the design (task 039).
 */

import { z } from "zod";
import type { Delivers } from "../mocks/patternQueue";

export const ORDER = { orderId: "1" };
export const USER = { name: "a" };
export const NEITHER = { id: 1 };
export const schemas = { order: z.object({ orderId: z.string() }), user: z.object({ name: z.string() }) };

export type SchemaNames = Record<string, keyof typeof schemas>;

/** One schema for each event of a fanout exchange */
export const events: SchemaNames = { created: "order", users: "user" };

export interface SchemaRow {
	id: string;
	delivers: Delivers;
	schema: SchemaNames;
	send: string;
	payload?: unknown;
	hooks: string[];
	/** Hooks that get the message without .validate(). None when the automatic check refuses it. */
	passes: string[];
	/** Hooks whose .validate() accepts it */
	valid: string[];
	/** What the test case fails with */
	error?: string;
	validateError?: string;
}

const REFUSED = "Auto-validation failed: subscribe";

/** @param every - The pattern of the broker that covers every topic */
export function schemaTable(every: "#" | "*"): SchemaRow[] {
	const all = ["orders.*", every];
	const byTopic: SchemaNames = { "orders.created": "order", [every]: "user" };
	const byPattern: SchemaNames = { "orders.*": "order", [every]: "user" };
	return [
		{ id: "S-01", delivers: "topic", schema: byTopic, send: "orders.created", hooks: all, passes: all, valid: all },
		{
			id: "S-02",
			delivers: "topic",
			schema: byTopic,
			send: "orders.created",
			payload: USER,
			hooks: all,
			passes: [],
			valid: [],
			error: `${REFUSED} "orders.created" of Subscriber "sub" does not match its schema.\n  orderId:`,
		},
		{
			id: "S-03",
			delivers: "topic",
			schema: byPattern,
			send: "orders.created",
			hooks: all,
			passes: all,
			valid: ["orders.*"],
			validateError: `message "orders.created" (schema of "${every}") of Subscriber "sub" does not match its schema.\n  name:`,
		},
		{
			id: "S-04",
			delivers: "topic",
			schema: byPattern,
			send: "users",
			payload: USER,
			hooks: all,
			passes: [every],
			valid: [every],
		},
		{
			id: "S-05",
			delivers: "topic",
			schema: byPattern,
			send: "orders.created",
			payload: NEITHER,
			hooks: all,
			passes: [],
			valid: [],
			error: `${REFUSED} "orders.created" of Subscriber "sub" does not match its schema.\n  schema of "`,
		},
		{
			id: "S-06",
			delivers: "fanout",
			schema: events,
			send: "",
			payload: USER,
			hooks: ["created", "users"],
			passes: ["created", "users"],
			valid: ["users"],
			validateError: 'message (schema of "created") of Subscriber "sub" does not match its schema.\n  orderId:',
		},
		{
			id: "S-07",
			delivers: "fanout",
			schema: events,
			send: "users",
			hooks: ["created", "users"],
			passes: [],
			valid: [],
			error: `${REFUSED} "users" of Subscriber "sub" does not match its schema.\n  name:`,
		},
		{
			id: "S-08",
			delivers: "topic",
			schema: { "orders.*": "order" },
			send: "orders.created",
			hooks: all,
			passes: all,
			valid: all,
		},
		{
			id: "S-09",
			delivers: "topic",
			schema: { users: "user" },
			send: "orders.created",
			hooks: all,
			passes: all,
			valid: [],
			validateError: 'No schema registered for message "orders.created" of Subscriber "sub"',
		},
	];
}

/** Both orders of subscribe() */
export const inBothOrders = (rows: SchemaRow[]) =>
	rows.flatMap((row) => [
		{ ...row, order: "declared", subscribe: row.hooks },
		{ ...row, order: "reversed", subscribe: row.hooks.toReversed() },
	]);
