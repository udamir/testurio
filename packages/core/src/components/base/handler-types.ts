/**
 * What the types of handlers mean for the chain and for the message.
 */

import type { Handler } from "./step.types";

/** One of testurio, or a method that a module has made with answer() */
export const isAnswer = ({ type, answers }: Handler): boolean => answers === true || ANSWERS.has(type);

/** Handlers that answer a message */
export const ANSWERS: ReadonlySet<string> = new Set(["mockResponse", "mockEvent"]);
/** Handlers after which no other one can run */
export const ENDS_CHAIN: ReadonlySet<string> = new Set([...ANSWERS, "drop"]);
/** Handlers whose result a proxy sends on */
export const CHANGES: ReadonlySet<string> = new Set(["transform", "proxy"]);
