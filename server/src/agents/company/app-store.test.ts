import { generateKeyPairSync, verify } from "node:crypto";
import { credentials } from "@avs/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { takeInbox } from "../units/messages.js";
import { AppleRefused, appleToken, appStoreApi, appStoreRound, appStoreSales, connectAppStore, KEY } from "./app-store.js";
import { allSales } from "./gumroad.js";

let t: TestCompany;
let vault: Record<string, string>;
let reports: Record<string, string>;
const saved = { ...appStoreApi };
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const p8 = keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const form = { issuer: "12ab34cd-0000-4000-8000-1234567890ab", key_id: "ABC123DEFG", vendor: "80000001", app: "1234567890", p8 };
const HEAD = "SKU\tTitle\tProduct Type Identifier\tUnits\tCustomer Currency\tCountry Code\tApple Identifier\tCustomer Price\tParent Identifier";
const report = (...lines: string[]) => [HEAD, ...lines].join("\n") + "\n";
const round = async () => {
  appStoreApi.lastCheck = 0;
  await appStoreRound();
};

beforeEach(() => {
  t = setUpCompany(true);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2031-03-20T12:00:00Z") });
  vault = {};
  reports = {};
  vi.spyOn(credentials, "get").mockImplementation((n) => vault[n] ?? null);
  vi.spyOn(credentials, "has").mockImplementation((n) => n in vault);
  vi.spyOn(credentials, "store").mockImplementation((n, v) => Boolean((vault[n] = v)));
  appStoreApi.report = async (_a, day) => reports[day] ?? null;
});
afterEach(() => {
  Object.assign(appStoreApi, saved);
  vi.useRealTimers();
  vi.restoreAllMocks();
  t.restore();
});

it("signs Apple's token with the key", () => {
  const [head, body, signature] = appleToken(form, 1000).split(".");
  expect(JSON.parse(Buffer.from(body, "base64url").toString())).toEqual({ iss: form.issuer, iat: 1000, exp: 1600, aud: "appstoreconnect-v1" });
  expect(verify("sha256", Buffer.from(`${head}.${body}`), { key: keys.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
});

it("stores the key only after Apple accepted it", async () => {
  expect(await connectAppStore({ ...form, p8: "x" })).toContain("not the key file");
  expect(await connectAppStore({ ...form, vendor: "abc" })).toContain("only digits");
  appStoreApi.report = async () => { throw new AppleRefused(403, "no"); };
  expect(await connectAppStore(form)).toContain("Sales and Reports");
  expect(vault).toEqual({});
  appStoreApi.report = async () => null;
  expect(await connectAppStore(form)).toBe(true);
  expect(KEY in vault).toBe(true);
});

it("books the company's app only, its purchases inside it, late reports once, and takes refunds back", async () => {
  await connectAppStore(form);
  reports["2031-03-10"] = report("APP\tNotes\t1F\t2\tEUR\tDE\t1234567890\t9.99\t", "OTHER\tGame\t1F\t5\tEUR\tDE\t999999999\t4.99\t",
    "APP\tNotes\t7F\t9\tEUR\tDE\t1234567890\t0\t");
  await round();
  expect(Object.values(appStoreSales()).map((s) => [s.product, s.amount, s.currency])).toEqual([["Notes", 999, "eur"], ["Notes", 999, "eur"]]);
  expect(takeInbox("ceo").map((m) => m.text).join()).toContain("2 paid, 2 first downloads");

  reports["2031-03-18"] = report("PRO\tNotes Pro\tIA1\t1\tUSD\tUS\t555555555\t4.99\tAPP", "APP\tNotes\t1F\t-1\tEUR\tDE\t1234567890\t-9.99\t");
  await round();
  await round();
  const news = takeInbox("ceo").map((m) => m.text);
  expect(news).toHaveLength(1);
  expect(news[0]).toContain("App Store on 2031-03-18: 1 × Notes Pro for 4.99 USD (US), 1 × Notes refunded");
  expect(Object.values(allSales()).map((s) => s.product).sort()).toEqual(["Notes", "Notes Pro"]);
});

it("says once when Apple refuses the key", async () => {
  await connectAppStore(form);
  appStoreApi.report = async () => { throw new AppleRefused(401, "no"); };
  const before = t.sent.length;
  await round();
  await round();
  expect(t.sent.slice(before).filter((x) => x.includes("Apple refuses the key"))).toHaveLength(1);
});
