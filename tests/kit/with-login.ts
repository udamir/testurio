/** A step for any component that can send this request: one of testurio, or one of the kit */

import { type Component, withSteps } from "testurio/extend";

/** A property and not a method: a login that needs more is then refused */
interface CanSendLogin {
	request: (operation: "login", options: { method: "POST"; path: "/login"; body: { user: string } }) => void;
	/** Twice is a compile error */
	login?: never;
}

export const withLogin = <C extends Component<CanSendLogin>>(client: C) =>
	withSteps(client, (steps) => ({
		login(user: string) {
			steps.request("login", { method: "POST", path: "/login", body: { user } });
		},
	}));
