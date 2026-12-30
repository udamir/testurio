/**
 * T-10 and T-20: what a failed step of the browser says, and what it never says.
 */

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import type { BrowserSteps } from "@testurio/browser";
import { definePage } from "@testurio/browser";
import { AllureReporter } from "@testurio/reporter-allure";
import { type TestCaseResult, TestScenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { checkout, FILES, newBrowser, type Site, startSite } from "../helpers/browser-site";
import { runCase } from "../helpers/run-case";

let site: Site;
const browser = newBrowser(() => site, { timeout: 2000 });

beforeAll(async () => {
	site = await startSite({
		"/": "<p id=status>new</p><button>Pay</button><button>Remove</button>",
		"/form": '<input id=password disabled><input id=code disabled><input id=shown value="hunter2-secret">',
		"/crash": "<p id=p>x</p>",
		"/login": `<form action="/done"><input id=password name=password><button>send</button></form><p id=text>-</p>
			<button id=save onclick="localStorage.setItem('typed', password.value); text.textContent = 'signed in with ' + password.value">s</button>
			<button id=throws onclick="throw new Error('bad: ' + password.value)">t</button>
			<button id=asks onclick="alert('wrong: ' + password.value)">a</button>`,
		"/field": `<input id=field type=password><label id=label>Code <input type=password></label><p id=text>-</p>
			<input class=both type=password><input class=both type=password>
			<button id=eye onclick="field.type = field.type === 'text' ? 'password' : 'text'">eye</button>
			<button id=save onclick="localStorage.setItem('typed', field.value); text.textContent = 'signed in with ' + field.value">s</button>
			<input id=leaves type=password oninput="this.remove()"><input id=plain>`,
		"/user": "<p id=text></p><script>text.textContent = 'token of ' + localStorage.getItem('typed')</script>",
	});
});
afterAll(() => site.stop());

const run = (build: (ui: BrowserSteps) => void): Promise<TestCaseResult> =>
	runCase([browser], (t) => build(t.use(browser)));

describe("T-10: what a failed step says", () => {
	it("a check that does not fit is failed", async () => {
		const { status, error, failure } = await run((ui) => {
			ui.page(checkout).open().expect("status").toHaveText("Paid");
		});
		expect([status, failure?.step]).toEqual(["failed", 2]);
		expect(error).toMatch(/Expected: "Paid"\s+Received: "new"/);
		expect(error).toContain('browser "expect status toHaveText "Paid""');
		expect(error).toContain('Browser "ui"');
		expect(error).not.toContain("\x1b");
		expect(failure?.error).toMatchObject({ matcherResult: { expected: "Paid", actual: "new" } });
	});

	it.each<[string, (ui: BrowserSteps) => void, RegExp]>([
		["a missing element", (ui) => ui.page(checkout).open().click("missing"), /Timeout 2000ms exceeded[\s\S]*#missing/],
		["two elements", (ui) => ui.page(checkout).open().click("anyButton"), /strict mode violation/],
		["the wrong element", (ui) => ui.page(checkout).open().fill("status", "x"), /not an <input>/],
	])("%s is broken", async (_, build, text) => {
		const { status, error, failure } = await run(build);
		expect([status, failure?.step]).toEqual(["broken", 2]);
		expect(error).toMatch(text);
		expect(error).not.toContain("\x1b");
	});

	it("functions of the test that throw", async () => {
		const broken = definePage({
			path: (): string => {
				throw new Error("no path yet");
			},
			elements: {
				bad: () => {
					throw new Error("no finder yet");
				},
			},
		});
		const byPath = await run((ui) => ui.page(broken).open());
		expect([byPath.failure?.code, byPath.error]).toEqual(["ERR_HANDLER_THREW", expect.stringContaining("no path yet")]);
		const byFinder = await run((ui) => ui.page(broken).click("bad"));
		expect(byFinder.error).toContain("no finder yet");
		expect(byFinder.error).toContain('element "bad"');
		const byValue = await run((ui) =>
			ui.page(checkout).fill("amount", () => {
				throw new Error("no value yet");
			})
		);
		expect(byValue.error).toContain("no value yet");
	});

	it("a page that has crashed", async () => {
		const { status, error } = await run((ui) => {
			ui.page(checkout).open();
			ui.run("crash", ({ page }) => page.goto("chrome://crash").catch(() => {}));
			ui.page(checkout).expect("status").toHaveText("new");
		});
		expect(status).not.toBe("passed");
		expect(error).toMatch(/crashed/i);
	});
});

const form = definePage({
	path: "/form",
	elements: {
		password: (page) => page.locator("#password"),
		code: (page) => page.locator("#code"),
		missing: (page) => page.locator("#missing"),
		shownPassword: (page) => page.locator("#shown"),
	},
});

describe("T-20: typed text is nowhere", () => {
	/** Everything that is known of a run: the result with its errors, and the files of Allure */
	async function everything(
		build: (ui: BrowserSteps) => void,
		{ init, passed = false }: { init?: (ui: BrowserSteps) => void; passed?: boolean } = {}
	): Promise<string> {
		const resultsDir = path.join(FILES, "allure-secrets");
		rmSync(resultsDir, { recursive: true, force: true });
		const scenario = new TestScenario({ name: "secrets", components: [browser] });
		scenario.addReporter(new AllureReporter({ resultsDir, includePayloads: true }));
		if (init) scenario.init((t) => init(t.use(browser)));
		const result = await scenario.run(testCase("types", (t) => build(t.use(browser))));
		expect(result.passed).toBe(passed);
		expect(existsSync(resultsDir)).toBe(true);
		const files = readdirSync(resultsDir)
			.filter((name) => name.endsWith(".json"))
			.map((name) => readFileSync(path.join(resultsDir, name), "utf8"));
		expect(files.length).toBeGreaterThan(0);
		// The tests themselves stand in the frames of a stack
		return [inspect(result, { depth: 12, showHidden: true }), ...files].join("\n").replace(/^\s+at .*$/gm, "");
	}

	const texts = {
		plain: "hunter2-secret",
		short: "x7",
		quotes: 'hun"ter2") - fill("a',
		lines: "hunter2\nsecret",
		backslash: "hun\\ter2",
	};

	// Six browsers one after another: about 11 s alone, up to 30 s beside the other files
	it.each(Object.entries(texts))("%s", { timeout: 90_000 }, async (name, text) => {
		const hidden = name === "short" ? '"x7' : text.slice(0, 5);
		// A disabled field takes the keys of pressSequentially() without an error
		for (const [method, element] of [
			["fill", "code"],
			["pressSequentially", "missing"],
		] as const) {
			const typed = await everything((ui) => ui.page(form).open()[method](element, text));
			const late = await everything((ui) =>
				ui
					.page(form)
					.open()
					[method](element, () => text)
			);
			const own = await everything((ui) => {
				ui.page(form).open();
				ui.run("own", ({ page }) => page.locator(`#${element}`)[method](text));
			});
			for (const all of [typed, late, own]) {
				if (method === "fill") expect(all).toContain('fill("***")');
				expect(all).not.toContain(hidden);
			}
		}
	});

	it("in a check that repeats the log of own code, when no step has typed anything", async () => {
		const all = await everything((ui) => {
			ui.page(form).open();
			const work = ui.run("own", ({ page }) =>
				page
					.locator("#code")
					.fill("own-typed", { timeout: 1000 })
					.catch((error: Error) => error.message)
			);
			work.assert("repeats it", (text) => {
				throw new Error(text ?? "");
			});
		});
		expect(all).toContain('fill("***")');
		expect(all).not.toContain("own-typed");
	});

	it("both values of a check on an element with the name of a secret", async () => {
		const all = await everything((ui) => ui.page(form).open().expect("shownPassword").toHaveValue("other-secret"));
		expect(all).toContain("expect shownPassword toHaveValue ***");
		expect(all).toMatch(/Expected: \*\*\*\s+Received: \*\*\*/);
		expect(all).not.toMatch(/hunter2|other-secret/);
	});

	it("a value that was read from such an element, and what was typed there before", async () => {
		const read = await everything((ui) =>
			ui
				.page(form)
				.open()
				.inputValue("shownPassword")
				.assert("is another one", (value) => value === "x")
		);
		expect(read).toContain("is another one");
		expect(read).not.toContain("hunter2");
		const later = await everything((ui) => {
			ui.page(form).open();
			ui.run("enable", ({ page }) => page.setContent("<input id=password><p id=code>hunter2-typed</p>"));
			ui.page(form).fill("password", "hunter2-typed").expect("code").toHaveText("x");
		});
		expect(later).toContain('Received: "***"');
		expect(later).not.toContain("hunter2");
	});

	describe("a typed password", () => {
		const PASSWORD = "Sup3rS3cret!&x <y>";
		const login = definePage({
			path: "/login",
			elements: {
				password: (page) => page.locator("#password"),
				send: (page) => page.getByText("send"),
				save: (page) => page.locator("#save"),
				throws: (page) => page.locator("#throws"),
				asks: (page) => page.locator("#asks"),
				text: (page) => page.locator("#text"),
			},
		});
		const user = definePage({ path: "/user", elements: { text: (page) => page.locator("#text") } });
		const typed = (ui: BrowserSteps, text = PASSWORD) => ui.page(login).open().fill("password", text);

		const cases: Record<string, [build: (ui: BrowserSteps) => void, told: string, passed?: boolean]> = {
			"that run() gives to assert()": [
				(ui) => {
					typed(ui);
					ui.run("reads", ({ page }) => page.locator("#password").inputValue()).assert("no", () => false);
				},
				'Received: "***"',
			],
			"in an object of run()": [
				(ui) => {
					typed(ui);
					ui.run("reads", async ({ page }) => ({
						user: { text: `is ${await page.locator("#password").inputValue()}` },
					})).assert("no", () => false);
				},
				'"text": "is ***"',
			],
			"in the address, as a form sends it": [
				(ui) => typed(ui).click("send").expect().toHaveURL("/nowhere"),
				"/done?password=***",
			],
			"in the address, as encodeURIComponent() writes it": [
				(ui) => {
					typed(ui);
					ui.run("goes", ({ page }) => page.goto(`/done?x=${encodeURIComponent(PASSWORD)}#a`));
					ui.page(login).expect().toHaveURL("/nowhere");
				},
				"/done?x=***#a",
			],
			"in an error of the page": [(ui) => typed(ui).click("throws"), "the page threw Error: bad: ***", true],
			"in a dialog": [(ui) => typed(ui).click("asks"), 'the alert \\"wrong: ***\\"', true],
			"in a failed assert() of onPageError()": [
				(ui) => {
					ui.onPageError().assert("none", () => false);
					typed(ui).click("throws");
				},
				'"message": "bad: ***"',
			],
			"in a failed assert() of onDialog()": [
				(ui) => {
					ui.onDialog().assert("none", () => false);
					typed(ui).click("asks");
				},
				'"message": "wrong: ***"',
			],
			"in the name of a check": [
				(ui) => typed(ui).click("save").expect("text").toHaveText(`signed in as ${PASSWORD}`),
				'expect text toHaveText \\"signed in as ***\\"',
			],
		};

		it.each(Object.entries(cases))("%s", async (_, [build, told, passed]) => {
			const all = await everything(build, { passed });
			expect(all.replaceAll("\\n", "\n").replaceAll('\\"', '"')).toContain(told.replaceAll('\\"', '"'));
			expect(all).not.toContain("Sup3r");
		});

		it("in init(), when a page of a test case shows it", async () => {
			const all = await everything((ui) => ui.page(user).open().expect("text").toHaveText("x"), {
				init: (ui) => typed(ui).click("save"),
			});
			expect(all).toContain("token of ***");
			expect(all).not.toContain("Sup3r");
		});

		it("in one test case, when the page of another one shows it", async () => {
			const session = new TestScenario({ name: "secrets", components: [browser] }).session();
			await session.start();
			await session.runTestCase(testCase("types", (t) => typed(t.use(browser))));
			const shows = testCase("shows", (t) => {
				const ui = t.use(browser);
				ui.run("shows", ({ page }) => page.setContent(`<p id=text>${"Sup3rS3cret!&amp;x &lt;y&gt;"}</p>`));
				ui.page(user).expect("text").toHaveText("x");
			});
			const { error } = await session.runTestCase(shows);
			await session.stop();
			expect(error).toContain('Received: "***"');
			expect(error).not.toContain("Sup3r");
		});

		it("the functions of the test get the real one, and their objects stay as they are", async () => {
			const seen: unknown[] = [];
			const mine = { text: PASSWORD };
			await everything((ui) => {
				ui.onDialog().assert("sees it", ({ message }) => seen.push(message) < 0);
				typed(ui).click("asks");
				ui.run("reads", () => mine).assert("sees it", ({ text }) => seen.push(text) < 0);
			});
			expect(seen).toEqual([`wrong: ${PASSWORD}`, PASSWORD]);
			expect(mine).toEqual({ text: PASSWORD });
		});

		it("with less than six characters is hidden only where it stands alone, so that texts can be read", async () => {
			const address = await everything((ui) => typed(ui, "in").click("send").expect().toHaveURL("/nowhere"));
			expect(address).toContain("/done?password=***");
			const text = await everything((ui) => typed(ui, "in").click("save").expect("text").toHaveText("x"));
			expect(text).toContain('Received: "signed in with in"');
			const value = await everything((ui) => {
				typed(ui, "in");
				ui.run("reads", ({ page }) => page.locator("#password").inputValue()).assert("no", () => false);
			});
			expect(value).toContain('Received: "***"');
		});
	});

	describe("a field that the page marks as a password, whatever its name is", () => {
		const PASSWORD = "Sup3rS3cretValue";
		const field = definePage({
			path: "/field",
			elements: {
				pwd: (page) => page.locator("#field"),
				label: (page) => page.locator("#label"),
				first: (page) => page.locator(".both").first(),
				both: (page) => page.locator(".both"),
				leaves: (page) => page.locator("#leaves"),
				plain: (page) => page.locator("#plain"),
				eye: (page) => page.locator("#eye"),
				save: (page) => page.locator("#save"),
				text: (page) => page.locator("#text"),
			},
		});
		const user = definePage({ path: "/user", elements: { text: (page) => page.locator("#text") } });

		it.each<[string, (ui: BrowserSteps) => void, string]>([
			[
				"in the text of the page",
				(ui) => ui.page(field).open().fill("pwd", PASSWORD).click("save").expect("text").toHaveText("x"),
				'Received: "signed in with ***"',
			],
			[
				"in a check of the field, with what the test expects",
				(ui) => ui.page(field).open().fill("pwd", PASSWORD).expect("pwd").toHaveValue("other-secret"),
				'expect pwd toHaveValue "***"',
			],
			[
				"that was typed key by key",
				(ui) => ui.page(field).open().pressSequentially("pwd", PASSWORD).click("save").expect("text").toHaveText("x"),
				'Received: "signed in with ***"',
			],
			[
				"after the page has made it readable",
				(ui) => ui.page(field).open().fill("pwd", PASSWORD).click("eye").expect("pwd").toHaveValue("x"),
				"Received: ***",
			],
			[
				"that was found by its label",
				(ui) => {
					ui.page(field).open().fill("label", PASSWORD);
					ui.run("reads", ({ page }) => page.getByLabel("Code").inputValue()).assert("no", () => false);
				},
				'Received: "***"',
			],
			[
				"that is one of two",
				(ui) => ui.page(field).open().fill("first", PASSWORD).expect("first").toHaveValue("x"),
				"Received: ***",
			],
			[
				"that is gone after it was typed",
				(ui) => {
					ui.page(field).open().fill("leaves", PASSWORD);
					ui.run("shows", () => PASSWORD).assert("no", () => false);
				},
				'Received: "***"',
			],
		])("%s", async (_, build, told) => {
			const all = await everything(build);
			expect(all.replaceAll('\\"', '"')).toContain(told);
			expect(all).not.toMatch(/Sup3r|other-secret/);
		});

		it("in init(), when a page of a test case shows it", async () => {
			const all = await everything((ui) => ui.page(user).open().expect("text").toHaveText("x"), {
				init: (ui) => ui.page(field).open().fill("pwd", PASSWORD).click("save"),
			});
			expect(all).toContain("token of ***");
			expect(all).not.toContain("Sup3r");
		});

		it("costs one call for each text, and no waiting for an element that is not there or not the only one", async () => {
			let calls = 0;
			const { path: address, elements } = field;
			// The answer for an element is kept, so the test needs elements that nobody has asked for
			const fresh = definePage({ path: address, elements: { ...elements, pwd: (page) => page.locator("#field") } });
			const count = (ui: BrowserSteps) =>
				ui.run("counts", ({ page }) => {
					const kind: object = Object.getPrototypeOf(page.locator("p"));
					const own: unknown = Reflect.get(kind, "evaluateAll");
					Reflect.set(kind, "evaluateAll", function counted(this: unknown, ...args: unknown[]) {
						calls++;
						return typeof own === "function" ? Reflect.apply(own, this, args) : undefined;
					});
					onTestFinished(() => void Reflect.set(kind, "evaluateAll", own));
				});
			const typed = await run((ui) => {
				count(ui);
				ui.page(fresh)
					.open()
					.fill("pwd", "one-secret")
					.fill("pwd", "two-secret")
					.fill("plain", "two")
					.click("save")
					.expect("plain")
					.toHaveValue("two");
			});
			expect([typed.error, calls]).toEqual([undefined, 2]);
			const both = await run((ui) => ui.page(field).open().fill("both", "x"));
			expect(both.error).toContain("strict mode violation");
			expect(calls).toBe(2);
		});

		it("in the names of the steps that did not run, and of those before", async () => {
			const all = await everything((ui) => {
				const steps = ui.page(field).open().expect("pwd").not.toHaveValue(PASSWORD);
				steps.fill("pwd", PASSWORD).expect("text").toHaveText("x").expect("pwd").toHaveValue(PASSWORD);
			});
			expect(all).toContain('expect pwd not toHaveValue "***"');
			expect(all).toContain('expect pwd toHaveValue "***"');
			expect(all).not.toContain("Sup3r");
		});

		it("when the page does not answer what kind of field it is", async () => {
			const all = await everything((ui) => {
				ui.run("no answer", ({ page }) => {
					const kind: object = Object.getPrototypeOf(page.locator("p"));
					const own: unknown = Reflect.get(kind, "evaluateAll");
					Reflect.set(kind, "evaluateAll", () => new Promise(() => {}));
					onTestFinished(() => void Reflect.set(kind, "evaluateAll", own));
				});
				ui.page(field).open().fill("plain", PASSWORD).expect("plain").toHaveValue("x");
			});
			expect(all).toContain("Received: ***");
			expect(all).not.toContain("Sup3r");
		});

		describe("one element for many fields", () => {
			const any = definePage({
				path: "/field",
				elements: { input: (page, id: string, _options?: { exact: boolean }) => page.locator(id) },
			});

			it("only the one that is a password is hidden", async () => {
				const { error } = await run((ui) =>
					ui
						.page(any)
						.open()
						.fill(["input", "#field"], PASSWORD)
						.fill(["input", "#plain"], "a normal text")
						.expect(["input", "#plain"])
						.toHaveValue("x")
				);
				expect(error).toMatch(/Expected: "x"\s+Received: "a normal text"/);
			});

			it.each<[string, (ui: BrowserSteps) => void]>([
				[
					"the same parameters",
					(ui) =>
						ui
							.page(any)
							.expect(["input", "#field", { exact: true }])
							.toHaveValue("x-secret"),
				],
				[
					"a function that returns them",
					(ui) =>
						ui
							.page(any)
							.expect(["input", () => "#field", { exact: true }])
							.toHaveValue(() => "x-secret"),
				],
			])("it is known again by %s", async (_, check) => {
				const all = await everything((ui) => {
					ui.page(any)
						.open()
						.fill(["input", "#field", { exact: true }], PASSWORD);
					check(ui);
				});
				expect(all).toMatch(/Expected: \*\*\*\s+Received: \*\*\*/);
				expect(all).not.toMatch(/Sup3r|x-secret(?!"\))/);
			});

			it("the next scenario knows nothing of it", async () => {
				await run((ui) => ui.page(any).open().fill(["input", "#field"], PASSWORD));
				const { error } = await run((ui) => ui.page(any).open().expect(["input", "#field"]).toHaveValue("x"));
				expect(error).toMatch(/Expected: "x"\s+Received: ""/);
			});
		});

		it("a field for normal text stays readable", async () => {
			const { error } = await run((ui) =>
				ui.page(field).open().fill("plain", "a normal text").expect("plain").toHaveValue("x")
			);
			expect(error).toContain('Received: "a normal text"');
		});
	});
});
