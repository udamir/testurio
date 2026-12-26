import { setTimeout } from "node:timers/promises";

/** For `during` of a mock */
export const pause = (time: number) => () => setTimeout(time);
