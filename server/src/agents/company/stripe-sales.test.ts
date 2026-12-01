import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentials, instance, readJson } from "@avs/core";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { ceoFiles } from "../ceo/settings.js";
import { readInbox } from "../units/messages.js";
import { checkSales, sales, salesLine, StripeRefused, stripeSales } from "./stripe-sales.js";

// The shell sees sales in Stripe itself: a new sale wakes the CEO, tells the founder and counts as a paying customer.

let t: TestCompany;
const saved = { ...stripeSales };
let pages: Record<string, unknown>[][];
let asked: number[];
const now = () => Math.floor(Date.now() / 1000);
const session = (id: string, email: string, paid = true, ago = 60) => ({ id, created: now() - ago, payment_status: paid ? "paid" : "unpaid",
  amount_total: 3500, currency: "usd", customer_details: { email }, payment_link: "plink_1",
  line_items: { data: [{ description: "Index page check" }] } });

beforeEach(() => {
  t = setUpCompany(true);
  pages = [];
  asked = [];
  credentials.get = (name) => (name === "stripe-read" ? "rk_test_x" : null);
  stripeSales.lastCheck = 0;
  stripeSales.page = async (_key, after) => {
    asked.push(after);
    return { data: pages.shift() ?? [], has_more: false };
  };
});
afterEach(() => {
  Object.assign(stripeSales, saved);
  t.restore();
});

describe("Stripe sales", () => {
  it("the first reading takes in earlier sales quietly; a new sale wakes the CEO and tells the founder", async () => {
    pages = [[session("cs_old", "a@example.com", true, 86_400), session("cs_open", "b@example.com", false)]];
    expect(await checkSales()).toBe(0);
    expect(Object.keys(sales())).toEqual(["cs_old"]);
    expect(t.sent).toEqual([]);
    expect(readJson<Record<string, { value: number }>>(ceoFiles.metrics, {}).paying_customers.value).toBe(1);

    stripeSales.lastCheck = 0;
    pages = [[session("cs_new", "c@example.com")]];
    expect(await checkSales()).toBe(1);
    expect(asked[1]).toBeGreaterThan(asked[0]);
    expect(t.sent.some((s) => s.includes("Sale through Stripe: Index page check for 35.00 USD, customer c@example.com"))).toBe(true);
    const wake = readInbox("ceo").at(-1)!;
    expect(wake.wake).toBe(true);
    expect(wake.text).toContain("gets what they paid for");
    expect(readJson<Record<string, { value: number }>>(ceoFiles.metrics, {}).paying_customers.value).toBe(2);
    expect(salesLine("2000-01-01")).toBe("Stripe sales: 2 (70.00 USD; Index page check 2)");
  });

  it("asks Stripe only every few minutes, never twice for the same sale, and not at all without a key", async () => {
    pages = [[session("cs_1", "a@example.com")]];
    await checkSales();
    await checkSales();
    expect(asked).toHaveLength(1);
    stripeSales.lastCheck = 0;
    pages = [[session("cs_1", "a@example.com")]];
    expect(await checkSales()).toBe(0);
    credentials.get = () => null;
    stripeSales.lastCheck = 0;
    await checkSales();
    expect(asked).toHaveLength(2);
  });

  it("can read with another keychain entry the founder named, and warns once when the key stops working", async () => {
    credentials.get = () => null;
    instance.values = { ...instance.values, stripe_sales_key: { service: "OtherStripe", account: "live" } };
    t.keys.OtherStripe = "rk_live_other";
    const keys: string[] = [];
    stripeSales.page = async (key) => {
      keys.push(key);
      throw new StripeRefused(401, "Stripe answered 401: expired");
    };
    await checkSales();
    stripeSales.lastCheck = 0;
    await checkSales();
    expect(keys).toEqual(["rk_live_other", "rk_live_other"]);
    expect(t.sent.filter((s) => s.includes("can no longer read sales"))).toHaveLength(1);
  });

  it("a higher count from the CEO stays", async () => {
    t.config({});
    const { writeFileSync } = await import("node:fs");
    writeFileSync(ceoFiles.metrics, JSON.stringify({ paying_customers: { value: 5, evidence: "mail", since: "2026-01-01T00:00" } }));
    pages = [[session("cs_1", "a@example.com")]];
    await checkSales();
    expect(readJson<Record<string, { value: number }>>(ceoFiles.metrics, {}).paying_customers.value).toBe(5);
  });
});
