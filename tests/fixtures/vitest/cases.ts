import { testCase } from "testurio";
import { service } from "./lib";

/** Test cases as they were written for scenario.run() */
export const shop = service("shop");
export const logIn = testCase("Log in", shop.work("Log in", { fails: () => process.env.FAIL === "Log in" }));
export const order = testCase("Order", shop.work("Order"));
export const pay = testCase("Pay", shop.work("Pay"));
export const search = testCase("Search", shop.work("Search"));
