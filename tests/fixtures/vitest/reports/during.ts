import { pause } from "../live/pause";

/** With STEPS a test case takes longer than the time between two messages */
export const during = process.env.STEPS ? pause(200) : undefined;
