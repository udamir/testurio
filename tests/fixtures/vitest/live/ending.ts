/** Code of the user in the main process that writes all the time, until it ends the process in the way of HOW */

export default function setup() {
	const { stdout, stderr } = process;
	let count = 0;
	setInterval(() => {
		count++;
		const text = count % 10 ? `<${count}>` : `<${count}>\n`;
		// Both go to the same terminal
		if (count % 3) stdout.write(text);
		else stderr.write(text);
		if (count !== 150) return;
		if (process.env.HOW === "exit") process.exit(3);
		if (process.env.HOW === "error") throw new Error("the end of the process");
		if (process.env.HOW === "rejection") Promise.reject(new Error("the end of the process"));
	}, 5);
	process.on("exit", () => stdout.write(`\ntotal ${count}\n`));
}
