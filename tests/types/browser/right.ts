import { definePage, role, type StepsOf } from "@testurio/browser";

const checkout = definePage({
	path: "/",
	elements: {
		pay: (page) => page.getByRole("button", { name: "Pay" }),
		amount: (page) => page.getByLabel("Amount"),
		size: (page) => page.getByLabel("Size"),
		status: (page) => page.locator("#state"),
		row: (page, id: string) => page.getByTestId(`row-${id}`),
		cell: (page, row: number, column: "price" | "state") => page.getByTestId(`${row}-${column}`),
		line: (page, index = 0) => page.locator(".line").nth(index),
	},
});
const order = definePage({
	path: (id: string) => `/orders/${id}`,
	elements: { total: (page) => page.locator("#total") },
});
const part = definePage({ elements: { close: (page) => page.locator("#close") } });
declare const ui: StepsOf<typeof checkout.path, typeof checkout.elements>;
declare const orderPage: StepsOf<typeof order.path, typeof order.elements>;
declare const partUi: StepsOf<undefined, typeof part.elements>;

// both forms of the owner
ui.open().fill("amount", "10").click("pay");
ui.open();
ui.fill("amount", "10");
ui.click("pay");
// checks chain, and the chain goes on
ui.click("pay").expect("status").toHaveText("Paid").expect("pay").toBeDisabled().click("status");
ui.expect("status").not.toBeVisible({ timeout: 1000 }).expect().toHaveURL("/thanks").expect().toHaveTitle(/Shop/);
// both signatures of toHaveAttribute
ui.expect("pay")
	.toHaveAttribute("disabled")
	.expect("pay")
	.toHaveAttribute("href", /x/)
	.expect("pay")
	.toHaveAttribute("href", "x", { timeout: 1 });
// elements with parameters
ui.click(["row", "P-1"]).expect(["cell", 1, "price"]).toHaveText("10").click("line").click(["line", 2]);
// values of earlier steps
let id = "";
ui.innerText("status")
	.assert("has an id", (text) => {
		id = text.slice(5);
	})
	.fill("amount", () => id)
	.expect(["row", () => id])
	.toHaveText(() => `order ${id}`);
orderPage
	.open(() => id)
	.expect("total")
	.toHaveText(["10", "20"]);
// a value that Playwright has no matcher for
ui.innerText("status")
	.retry((text) => Number(text) < 10, { timeout: 2000 })
	.assert((text) => text.length > 1)
	.click("pay");
// more of Playwright's own arguments
ui.click("pay", { button: "right", timeout: 20_000 })
	.selectOption("size", { label: "L" })
	.selectOption("size", ["a", "b"])
	.setInputFiles("amount", { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") })
	.setChecked("pay", true)
	.press("amount", "Enter")
	.check("pay");
ui.inputValue("amount").assert((text) => text.toUpperCase() === text);
ui.getAttribute("pay", "href").assert((text) => text === null || text.startsWith("/"));
partUi.click("close").expect("close").toBeHidden();
const form = definePage({
	path: "/form",
	elements: {
		pay: role("button", { name: "Pay" }),
		amount: role("textbox", { name: /amount/i, exact: true }),
		terms: role("checkbox", { name: "Terms" }),
		size: role("combobox"),
		volume: role("slider"),
		free: (page) => page.locator("#x"),
	},
});
declare const formUi: StepsOf<typeof form.path, typeof form.elements>;
formUi
	.open()
	.fill("amount", "10")
	.check("terms")
	.selectOption("size", "L")
	.fill("size", "L")
	.fill("volume", "3")
	.click("pay")
	.press("pay", "Enter")
	.fill("free", "x")
	.expect("pay")
	.toBeEnabled();
// what works in some form of HTML is allowed, but for typing into a button, checkbox or radio: contenteditable, <input type=submit>, an element in a label
declare const roles: StepsOf<"/", typeof editable.elements>;
const editable = definePage({
	path: "/",
	elements: {
		button: role("button"),
		box: role("checkbox"),
		radio: role("radio"),
		cell: role("cell"),
		heading: role("heading"),
		text: role("textbox"),
		paragraph: role("paragraph"),
		item: role("listitem"),
		link: role("link"),
	},
});
roles
	.fill("cell", "x")
	.fill("heading", "x")
	.fill("paragraph", "x")
	.fill("item", "x")
	.fill("link", "x")
	.check("text")
	.selectOption("text", "a")
	.check("radio");
roles
	.inputValue("box")
	.assert((text) => text === "on")
	.inputValue("button")
	.assert((text) => text === "Send");
// the way out for a button that is contenteditable: a function, which allows everything
declare const editor: StepsOf<"/", typeof editorPage.elements>;
const editorPage = definePage({ path: "/", elements: { button: (page) => page.getByRole("button") } });
editor.fill("button", "x").clear("button");

export { checkout, formUi, order, orderPage, partUi, roles, ui };
