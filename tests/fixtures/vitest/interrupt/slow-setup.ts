import { record } from "../record";

/** The end of the setup never comes when TEARDOWN is "hangs", and also keeps the process alive when it is "works" */
export default () => async () => {
	record("teardown");
	const { TEARDOWN } = process.env;
	if (TEARDOWN === "works") setInterval(() => {}, 1000);
	if (TEARDOWN) await new Promise(() => {});
};
