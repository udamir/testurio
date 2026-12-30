/**
 * T-01: one test with a page, a proxy, a mock, Kafka and PostgreSQL.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { PostgresAdapter } from "@testurio/adapter-pg";
import { Kafka, logLevel, type Producer } from "kafkajs";
import { DataSource, Subscriber, TestScenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTopics } from "../containers/kafka.container";
import {
	charge,
	checkout,
	createOrder,
	login,
	newBrowser,
	newGateway,
	newPayment,
	type Site,
	startShop,
} from "../helpers/browser-site";

const { TESTURIO_KAFKA_BROKERS: brokers, TESTURIO_POSTGRES_URL: url } = process.env;
/** The body of a skipped describe() runs too */
const connectionString = url ?? "postgres://localhost/none";
const TOPIC = `payments-${process.pid}`;
const TABLE = `orders_${process.pid}`;

describe.skipIf(!brokers || !url)("T-01: the full example", () => {
	const kafka = { brokers: brokers?.split(",") ?? [] };
	/** What the shop itself stores */
	const store = new DataSource("store", { adapter: new PostgresAdapter({ connectionString }) });
	const query = (text: string, values?: unknown[]) => store.exec((client) => client.query(text, values));
	let producer: Producer;
	let shop: Site;
	const payment = newPayment();

	beforeAll(async () => {
		await store.start();
		await createTopics(kafka.brokers, [TOPIC]);
		await query(`create table ${TABLE} (id text primary key, amount int, state text)`);
		producer = new Kafka({ ...kafka, logLevel: logLevel.NOTHING }).producer();
		await producer.connect();
		shop = await startShop({
			paymentPort: () => payment.address.port,
			onPaid: async ({ id, amount }) => {
				await query(`insert into ${TABLE} values ($1, $2, $3)`, [id, amount, "paid"]);
				await producer.send({ topic: TOPIC, messages: [{ value: JSON.stringify({ orderId: id, amount }) }] });
			},
		});
	});
	afterAll(async () => {
		await query(`drop table ${TABLE}`);
		await Promise.all([producer.disconnect(), store.stop(), shop.stop()]);
	});

	it("pays an order", async () => {
		const gateway = newGateway(() => shop.port);
		const events = new Subscriber<Record<string, { orderId: string; amount: number }>>("events", {
			adapter: new KafkaAdapter(kafka),
		});
		const db = new DataSource("db", { adapter: new PostgresAdapter({ connectionString }) });
		const browser = newBrowser(() => gateway.address);

		const scenario = new TestScenario({ name: "shop", components: [payment, gateway, events, db, browser] }).init(
			(t) => {
				t.use(browser)
					.page(login)
					.open()
					.fill("user", "anna")
					.fill("password", "secret")
					.click("signIn")
					.expect()
					.toHaveURL("/");
			}
		);
		const pays = testCase("pays an order", (t) => {
			const ui = t.use(browser).page(checkout);

			ui.open().expect("user").toHaveText("anna dark").fill("amount", "10").click("pay");

			t.use(gateway)
				.waitRequest("createOrder", createOrder)
				.assert("the amount of the page", (request) => request.body.amount === 10);
			t.use(payment)
				.waitRequest("charge", charge)
				.mockResponse(() => ({ code: 200, body: { paymentId: "P-1" } }));

			ui.expect("status").toHaveText("Paid P-1").expect(["row", "P-1"]).toBeVisible();

			t.use(events)
				.waitMessage(TOPIC)
				.timeout(15_000)
				.assert("names the order", ({ payload }) => payload.orderId === "P-1");
			t.use(db)
				.exec("find order", (client) => client.query<{ state: string }>(`select state from ${TABLE} where id = 'P-1'`))
				.assert("is paid", ({ rows }) => rows[0]?.state === "paid");
		});
		const { testCases, error } = await scenario.run(pays);
		expect([error, testCases[0].error, testCases[0].warnings]).toEqual([undefined, undefined, []]);
	});
});
