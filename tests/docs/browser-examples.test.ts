/**
 * Runs the examples about the browser as they are printed, with a shop that has what they need. Only the ports, the
 * browser and the folder of the pictures are replaced.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FILES, LAUNCH, type Site, startSite } from "../helpers/browser-site";
import { getFreePort } from "../helpers/free-port";
import { runModules } from "./run-modules";
import { modulesOf, ROOT_DIR } from "./snippets";

const CHECKOUT = `<label>Amount <input id=amount></label><button id=pay>Pay</button><p id=status></p>
	<ul><li>1</li><li>2</li><li>3</li></ul><button data-testid=row-P-1 id=row>P-1</button>
	<script>
		row.onclick = () => {
			confirm("Remove P-1?");
			throw new Error("no analytics");
		};
		pay.onclick = async () => {
			const body = JSON.stringify({ amount: Number(amount.value) });
			const headers = { "content-type": "application/json" };
			const { id } = await (await fetch("/api/orders", { method: "POST", headers, body })).json();
			document.getElementById("status").textContent = id ? "Paid " + id : "Paid";
		};
	</script>`;
const LOGIN = `<label>User <input></label><label>Password <input type=password></label>
	<button onclick="location.href = '/'">Sign in</button>`;

let site: Site;
beforeAll(async () => {
	site = await startSite({
		"/checkout": CHECKOUT,
		"/login": LOGIN,
		"/form": "<form action=/send method=post><button>Send</button></form>",
		"/send": ({ headers }, response) => {
			// Away from the proxy, as a system does that knows only its own address
			const isOwn = headers.origin === "http://localhost:4000";
			response.writeHead(isOwn ? 302 : 403, { location: `http://${headers.host}/thanks` }).end();
		},
		"/api/orders": "{}",
	});
});
afterAll(() => site.stop());

/** The port of the site, or a free one for each proxy */
async function portsFor(sources: string[]): Promise<Map<string, number>> {
	const ports = new Map<string, number>();
	for (const [, printed] of sources.flatMap((source) => [...source.matchAll(PORT)])) {
		if (!ports.has(printed)) ports.set(printed, printed.startsWith("4") ? site.port : await getFreePort());
	}
	return ports;
}

const PORT = /\bport: (\d+)/g;

it.each([
	["docs-site/guide/browser.md", 8],
	["packages/browser/README.md", 1],
	["README.md", 1],
])("T-29: the examples of %s pass without a warning", { timeout: 60_000 }, async (page, count) => {
	const modules = modulesOf(page);
	const ports = await portsFor(modules.map(({ source }) => source));
	await mkdir(path.join(ROOT_DIR, "temp"), { recursive: true });
	const directory = await mkdtemp(path.join(ROOT_DIR, "temp/docs-examples-"));
	const own = `launch: ${JSON.stringify(LAUNCH)}, outputDir: ${JSON.stringify(FILES)},`;
	try {
		for (const { name, source } of modules) {
			const code = source
				.replaceAll(PORT, (_, printed) => `port: ${ports.get(printed)}`)
				.replaceAll(/new Browser\('[\w-]+', \{/g, (start) => `${start} ${own}`);
			await writeFile(path.join(directory, `${name}.ts`), code);
		}
		// The others of README.md run in run-examples.test.ts
		const shown = page === "README.md" ? modules.filter(({ code }) => code.includes("@testurio/browser")) : modules;
		expect(await runModules(directory, shown)).toBe(count);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
