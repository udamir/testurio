import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineComponent, event, moduleError } from "testurio/extend";

export interface FileSeen {
	name: string;
	content: string;
}
const written = event<FileSeen>("file");
const deleted = event<{ name: string }>("deleted file");
const hit =
	(pattern: string | RegExp) =>
	({ name }: { name: string }) =>
		typeof pattern === "string" ? name === pattern : pattern.test(name);

export const fileWatcher = (name: string, root: string) => {
	const folderIn = (run: string, testCaseId = "scenario") => join(run, testCaseId);
	return defineComponent({
		kind: "FileWatcher",
		name,
		role: "resource",
		start: () => {
			mkdirSync(root, { recursive: true });
			return mkdtempSync(join(root, `${name}-`));
		},
		stop: (run) => rmSync(run, { recursive: true, force: true }),
		testCase: {
			open: async ({ state, emit, fail, testCase }) => {
				const folder = folderIn(state, testCase?.id);
				mkdirSync(folder, { recursive: true });
				// Without chokidar, as the design allows: the folder is read again and again, fs.watch() gives no events in
				// some sandboxes and containers
				const known = new Map<string, string>();
				const watcher = setInterval(() => {
					const names = new Set(readdirSync(folder));
					for (const name of names) {
						const content = readFileSync(join(folder, name), "utf8");
						if (known.get(name) === content) continue;
						known.set(name, content);
						emit(written, { name, content }).catch(fail);
					}
					for (const name of [...known.keys()].filter((one) => !names.has(one))) {
						known.delete(name);
						emit(deleted, { name }).catch(fail);
					}
				}, 20);
				return { folder, watcher };
			},
			close: async ({ folder, watcher }) => {
				clearInterval(watcher);
				rmSync(folder, { recursive: true, force: true });
			},
		},
		/** The folder of one test case, for the component that writes into it */
		expose: (state) => ({ folderOf: (testCaseId: string) => folderIn(state(), testCaseId) }),
		// Watch before the first action, so that nothing is missed
		hooksReady: ({ own }) => own(),
		steps: (make) => ({
			write: (file: string, content: string) =>
				make.action(file, async ({ own }) => writeFileSync(join((await own()).folder, file), content)),
			remove: (file: string) => make.action(file, async ({ own }) => rmSync(join((await own()).folder, file))),
			onFile: (pattern: string | RegExp) => make.on(written, { matcher: hit(pattern) }),
			waitFile: (pattern: string | RegExp) => make.wait(written, { label: `${pattern}`, matcher: hit(pattern) }),
			waitDeleted: (pattern: string | RegExp) => make.wait(deleted, { label: `${pattern}`, matcher: hit(pattern) }),
			expectNoFile: (pattern: string | RegExp) =>
				make.check(String(pattern), async ({ own }) => {
					const found = readdirSync((await own()).folder).filter((file) => hit(pattern)({ name: file }));
					if (found.length > 0) throw moduleError("files/THERE", `There are files that fit ${pattern}: ${found}`);
				}),
		}),
	});
};
