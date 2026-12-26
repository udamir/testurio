/** Code of the user in the main process that writes to the terminal, also while the tests run */

export default function setup() {
	if (process.env.FAIL) throw new Error("the setup has failed");
	console.log("setup starts");
	process.stdout.write("setup waits");
	let count = 0;
	const timer = setInterval(() => {
		if (++count > 3) clearInterval(timer);
		else if (count === 2) process.stdout.write("setup without a line end");
		else console.log(`setup ${count}`);
	}, 250);
	return () => {
		clearInterval(timer);
		console.log("setup ends");
	};
}
