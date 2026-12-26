import { record } from "../record";

/** The end of the setup never comes when TEARDOWN is "hangs" */
export default () => async () => {
	record("teardown");
	if (process.env.TEARDOWN === "hangs") await new Promise(() => {});
};
