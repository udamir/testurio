/** Names that are hard to show in one line */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

const NAMES = [
	"Pay an order that has a voucher, two addresses and a card of another country",
	"注文の支払いとキャンセルを同時に行う場合のテスト",
	"Pay 👨‍👩‍👧‍👦 with 💳 and a family card in the shop of the airport 🛫",
	"Colours \u001b[31mred\u001b[0m and\ntwo lines, password=s3cret-value",
];

describe("Orders of the shop", () => {
	const s = service("orders");
	const test = scenarioTest({ components: s.components, concurrent: true });
	for (const name of NAMES) test(name, s.work(name, { during: pause(Number(process.env.PAUSE ?? 1200)) }));
});
