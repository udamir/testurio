import { Browser, definePage, role } from "@testurio/browser";
import { type HttpProtocol, type Server, testCase } from "testurio";
import { formUi, orderPage, partUi, roles, ui } from "./right";

// @ts-expect-error no such element
ui.click("pya");
// @ts-expect-error no such action
ui.clik("pay");
// @ts-expect-error fill needs a text
ui.fill("amount");
// @ts-expect-error fill needs a text, no number
ui.fill("amount", 5);
// @ts-expect-error wrong value of a function
ui.fill("amount", () => 5);
// @ts-expect-error no such option
ui.click("pay", { timeot: 5 });
// @ts-expect-error options are no function
ui.click("pay", () => ({ timeout: 5 }));
// @ts-expect-error the row needs its id
ui.click("row");
// @ts-expect-error the row needs its id
ui.click(["row"]);
// @ts-expect-error the id is a text
ui.click(["row", 5]);
// @ts-expect-error one parameter too many
ui.click(["row", "a", "b"]);
// @ts-expect-error no such column
ui.expect(["cell", 1, "prize"]).toHaveText("1");
// @ts-expect-error no such matcher
ui.expect("status").toHaveTxt("x");
// @ts-expect-error toHaveCount needs a number
ui.expect("status").toHaveCount("1");
// @ts-expect-error a matcher is missing before the next action
ui.expect("status").click("pay");
// @ts-expect-error a matcher of an element, not of the page
ui.expect().toHaveText("x");
// @ts-expect-error a matcher of the page, not of an element
ui.expect("status").toHaveURL("/");
// @ts-expect-error a predicate is not possible, a function gives a value
ui.expect().toHaveURL((url: URL) => url.pathname === "/");
// @ts-expect-error a click has no value to check
ui.click("pay").assert(() => true);
ui.expect("status")
	.toHaveText("x")
	// @ts-expect-error a check has no value to check
	.assert(() => true);
// @ts-expect-error a value that nobody checks does nothing
ui.innerText("status").click("pay");
// @ts-expect-error the text is a string
ui.innerText("status").assert((text) => text.foo);
// @ts-expect-error the attribute may be missing
ui.getAttribute("pay", "href").assert((text) => text.startsWith("/"));
ui.innerText("status")
	.assert((t) => t === "a")
	.click("pay")
	// @ts-expect-error after the next action the value is gone
	.assert((t) => t === "a");
// @ts-expect-error the page needs an id
orderPage.open();
// @ts-expect-error the page has no parameters
ui.open("x");
// @ts-expect-error a part of a page has no path
partUi.open();
// @ts-expect-error looks once: use expect('pay').toBeVisible()
ui.isVisible("pay");
// @ts-expect-error looks once: use expect('pay').toHaveCount(2)
ui.count("pay");
// @ts-expect-error code in the page belongs into run()
ui.evaluate("pay", () => 1);
// @ts-expect-error no picture as a step
ui.screenshot("pay");
// @ts-expect-error needs the runner of Playwright
ui.expect("pay").toHaveScreenshot();
// @ts-expect-error every object has it, and it checks nothing
ui.expect("pay").toString();
// @ts-expect-error the same after not
ui.expect("pay").not.valueOf();
// @ts-expect-error the same for the page
ui.expect().toString();
// @ts-expect-error soft checks do not exist
ui.expect.soft("pay");
// @ts-expect-error a finder returns a Locator
definePage({ path: "/", elements: { a: (page) => page.title() } });
// @ts-expect-error page has no such method
definePage({ path: "/", elements: { a: (page) => page.getByRol("button") } });

// @ts-expect-error a button cannot be checked
formUi.check("pay");
// @ts-expect-error a button has no options
formUi.selectOption("pay", "L");
// @ts-expect-error a checkbox has no options
formUi.selectOption("terms", "L");
// @ts-expect-error its result is any
ui.ariaSnapshotJSON("pay");
// @ts-expect-error no such role
role("buton");
// @ts-expect-error no such option of a role
role("button", { nam: "Pay" });
// @ts-expect-error a button takes no text
formUi.fill("pay", "10");
// @ts-expect-error a button has no text to remove
formUi.clear("pay");
// @ts-expect-error the same late in a chain
formUi.open().fill("amount", "10").fill("pay", "10");
// @ts-expect-error a checkbox takes no text
roles.fill("box", "x");
// @ts-expect-error a checkbox has no text to remove
roles.clear("box");
// @ts-expect-error a radio button takes no text
roles.fill("radio", "x");
// @ts-expect-error a radio button has no text to remove
roles.clear("radio");

// ─── The component and its other steps ───

const browser = new Browser("ui", { targetAddress: { host: "localhost", port: 1 } });
export const cases = testCase("wrong uses", (t) => {
	const steps = t.use(browser);
	// @ts-expect-error a dialog has no such field
	steps.onDialog({ matcher: (dialog) => dialog.text === "x" });
	// @ts-expect-error the answer comes last
	steps.onDialog().accept().dismiss();
	// @ts-expect-error the text of a prompt is a string
	steps.onDialog().accept(5);
	// @ts-expect-error an error of the page has no answer
	steps.onPageError().accept();
	// @ts-expect-error the title is a string
	steps.run("title", ({ page }) => page.title()).assert((title) => title.foo);
	// @ts-expect-error a description is needed
	steps.run(({ page }) => page.title());
	// @ts-expect-error the tab has no such field
	steps.run("x", ({ browser: other }) => other);
	// @ts-expect-error not the result of definePage()
	steps.page("/");
	t.use(server).waitRequest("get", { method: "GET", path: "/", matcher: steps.sent });
	// @ts-expect-error `sent` is a matcher and no step
	steps.sent("x");
});
declare const server: Server<HttpProtocol<{ get: { request: { method: "GET"; path: "/" }; response: { code: 200 } } }>>;

// @ts-expect-error where the page is must be known
new Browser("ui", {});
// @ts-expect-error no such browser
new Browser("ui", { targetAddress: { host: "localhost", port: 1 }, browser: "chrome" });
// @ts-expect-error no such option
new Browser("ui", { targetAddress: { host: "localhost", port: 1 }, headless: true });
// @ts-expect-error testurio decides who handles a signal
new Browser("ui", { targetAddress: { host: "localhost", port: 1 }, launch: { handleSIGINT: true } });
// @ts-expect-error the address of the page is `targetAddress`
new Browser("ui", { targetAddress: { host: "localhost", port: 1 }, context: { baseURL: "http://localhost" } });
