import { service } from "../../lib";

const lifetime = "run";

/** The command looks for the text in the source, and does not find it here */
export const hidden = service("hidden", { lifetime });
