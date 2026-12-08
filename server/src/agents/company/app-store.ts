import { createPrivateKey, sign } from "node:crypto";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { credentials, isoLocal, log, paths, readJson, writeJson } from "@avs/core";
import { notify } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { countCustomers } from "./gumroad.js";
import type { Sale } from "./stripe-sales.js";

/**
 * Sales in the App Store the shell reads itself, from Apple's daily sales report. The founder stores a team key of App
 * Store Connect with the role for sales and reports: it can read numbers and nothing else, no app, no contract, no bank
 * account. Only the company's own app counts, whatever else the account sells. Agents never get the key.
 */

export const KEY = "app-store-connect";
const API = "https://api.appstoreconnect.apple.com/v1/salesReports";
/** How far the first reading looks back. */
const FIRST_DAYS = 30;
/** Apple may bring a day's report late; after that many days "no sales" is final. */
const LATE_DAYS = 4;
const DAY_MS = 86_400_000;

interface Access { issuer: string; key_id: string; vendor: string; app: string; p8: string }
/** days: the reports already booked; sku: the app's own SKU, which its in-app purchases name as their parent. */
type Book = { app?: string; title?: string; days: Record<string, number>; sku?: string; downloads: Record<string, number>; sales: Record<string, Sale>; failing?: boolean };
const bookFile = () => join(paths.state, "app_store.json");
const book = (): Book => readJson<Book>(bookFile(), { days: {}, downloads: {}, sales: {} });

export const appStoreSales = (): Record<string, Sale> => book().sales;
/** The name of the company's app, once a report named it. */
export const appStoreTitle = (): string | null => book().title ?? null;

export class AppleRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Apple's way in: a token signed with the key, good for ten minutes. */
export function appleToken(a: Pick<Access, "issuer" | "key_id" | "p8">, now = Math.floor(Date.now() / 1000)): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const text = `${part({ alg: "ES256", kid: a.key_id, typ: "JWT" })}.${part({ iss: a.issuer, iat: now, exp: now + 600, aud: "appstoreconnect-v1" })}`;
  return `${text}.${sign("sha256", Buffer.from(text), { key: createPrivateKey(a.p8), dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

export const appStoreApi = {
  everySeconds: 3600,
  lastCheck: 0,
  /** A day's report as text, or null when Apple has none for it; tests replace it. */
  async report(a: Access, day: string): Promise<string | null> {
    const q = new URLSearchParams({ "filter[frequency]": "DAILY", "filter[reportType]": "SALES", "filter[reportSubType]": "SUMMARY",
      "filter[vendorNumber]": a.vendor, "filter[reportDate]": day });
    const r = await fetch(`${API}?${q}`, { headers: { authorization: `Bearer ${appleToken(a)}`, accept: "application/a-gzip, application/json" },
      signal: AbortSignal.timeout(60_000) });
    if (r.ok) return gunzipSync(Buffer.from(await r.arrayBuffer())).toString("utf8");
    const j = (await r.json().catch(() => ({}))) as { errors?: { detail?: string }[] };
    const detail = String(j.errors?.[0]?.detail ?? "").slice(0, 200);
    if (r.status === 404 && !/vendor/i.test(detail)) return null;
    throw new AppleRefused(r.status, `Apple answered ${r.status}: ${detail}`);
  },
};

/** Apple's days run in California. */
const appleDay = (at: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(at));
const before = (day: string, days: number): string => new Date(Date.parse(`${day}T12:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

function rows(text: string): Record<string, string>[] {
  const [head, ...lines] = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split("\t").map((x) => x.trim()));
  return lines.map((l) => Object.fromEntries((head ?? []).map((h, i) => [h, l[i] ?? ""])));
}

const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;

/** Books one day's report; returns what was sold in words, "" for nothing. */
function bookDay(b: Book, app: string, day: string, text: string): string {
  const all = rows(text);
  b.sku = all.find((r) => r["Apple Identifier"] === app)?.SKU || b.sku;
  const mine = all.filter((r) => r["Apple Identifier"] === app || (b.sku && r["Parent Identifier"] === b.sku));
  const said: string[] = [];
  for (const [i, r] of mine.entries()) {
    const units = Number(r.Units) || 0;
    const price = Math.round(Math.abs(Number(r["Customer Price"]) || 0) * 100);
    const currency = r["Customer Currency"] || "usd";
    const title = r.Title || "App";
    if (r["Apple Identifier"] === app) {
      b.title = title;
      // 1 and its kinds are first downloads; 3 is a download again, 7 an update
      if (/^F?1/.test(r["Product Type Identifier"]) && units > 0) b.downloads[day] = (b.downloads[day] ?? 0) + units;
    }
    if (!price || !units) continue;
    if (units < 0) {
      // Apple names no buyer: a refund takes back the latest sale of the same thing at the same price
      const same = Object.entries(b.sales).filter(([, s]) => s.product === title && s.amount === price && s.currency === currency.toLowerCase())
        .sort(([, x], [, y]) => y.time.localeCompare(x.time)).slice(0, -units);
      for (const [id] of same) delete b.sales[id];
      said.push(`${-units} × ${title} refunded`);
      continue;
    }
    for (let n = 0; n < units; n++) {
      const id = `appstore-${day}-${i}-${n}`;
      b.sales[id] = { time: isoLocal(new Date(`${day}T20:00:00Z`)), amount: price, currency: currency.toLowerCase(), product: title, customer: id, link: null,
        delivered: "by the App Store" };
    }
    said.push(`${units} × ${title} for ${money(price, currency)} (${r["Country Code"] || "?"})`);
  }
  return said.join(", ");
}

/** Reads the reports that are still open. The first reading takes in what was sold before. Returns how many sales are new. */
export async function readAppStore(a: Access): Promise<number> {
  let b = book();
  if (b.app && b.app !== a.app) b = { days: {}, downloads: {}, sales: {} };
  const first = !b.app;
  const had = Object.keys(b.sales).length;
  const news: string[] = [];
  const today = appleDay(Date.now());
  for (let ago = FIRST_DAYS; ago >= 1; ago--) {
    const day = before(today, ago);
    if (day in b.days) continue;
    const text = await appStoreApi.report(a, day);
    if (text === null) {
      if (ago > LATE_DAYS) b.days[day] = 0;
      continue;
    }
    const said = bookDay(b, a.app, day, text);
    b.days[day] = 1;
    if (said) news.push(`App Store on ${day}: ${said}`);
  }
  b.app = a.app;
  delete b.failing;
  writeJson(bookFile(), b);
  countCustomers();
  const count = Object.keys(b.sales).length;
  const downloads = Object.values(b.downloads).reduce((x, y) => x + y, 0);
  if (first) {
    log(`App Store read for the first time: ${count} sales`);
    deliver("shell", "ceo", `The shell now reads the App Store sales of the company's app itself, once a day's report is out (usually the next day). In the last `
      + `${FIRST_DAYS} days: ${count} paid, ${downloads} first downloads.${news.length ? `\n${news.join("\n")}` : ""}\nNobody has to ask the founder for these numbers any more; `
      + "close what still asks for them and pass them to whoever waits.", true);
  } else if (news.length) {
    log(news.join("; "));
    notify(news.join("\n"), "done");
    deliver("shell", "ceo", `${news.join("\n")}\nApple took the payment and delivered.`, true);
  }
  return first ? 0 : count - had;
}

function access(): Access | null {
  const text = credentials.get(KEY);
  return text ? JSON.parse(text) as Access : null;
}

/** One round, at most every hour, and nothing without the key. */
export async function appStoreRound(): Promise<void> {
  if (Date.now() / 1000 - appStoreApi.lastCheck < (!book().app && !book().failing && credentials.has(KEY) ? 60 : appStoreApi.everySeconds)) return;
  appStoreApi.lastCheck = Date.now() / 1000;
  try {
    const a = access();
    if (a) await readAppStore(a);
  } catch (e) {
    log(`App Store sales not readable: ${(e as Error).message}`);
    const b = book();
    if (e instanceof AppleRefused && [401, 403].includes(e.status) && !b.failing) {
      writeJson(bookFile(), { ...b, failing: true });
      notify("The shell can no longer read the App Store sales: Apple refuses the key. Connect App Store Connect again in HQ under Connections.", "problem");
    }
  }
}

/** The founder connects App Store Connect: Apple is asked once, then the key goes into the vault. True, or the reason. */
export async function connectAppStore(d: Record<string, unknown>): Promise<true | string> {
  const word = (k: string) => String(d[k] ?? "").trim();
  const a: Access = { issuer: word("issuer").toLowerCase(), key_id: word("key_id").toUpperCase(), vendor: word("vendor"), app: word("app"), p8: word("p8") };
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(a.issuer)) return "The issuer ID looks like 12ab34cd-… with 36 characters; it stands above the list of keys.";
  if (!/^[A-Z0-9]{8,14}$/.test(a.key_id)) return "The key ID has about ten letters and digits; it stands beside the key.";
  if (!/^\d{6,12}$/.test(a.vendor)) return "The vendor number has only digits, usually eight.";
  if (!/^\d{6,12}$/.test(a.app)) return "The app's Apple ID has only digits.";
  try {
    if (createPrivateKey(a.p8).asymmetricKeyType !== "ec") throw new Error();
  } catch {
    return "This is not the key file from Apple (AuthKey_….p8).";
  }
  try {
    await appStoreApi.report(a, before(appleDay(Date.now()), 2));
  } catch (e) {
    log(`HQ: App Store Connect not connected: ${(e as Error).message}`);
    const status = e instanceof AppleRefused ? e.status : 0;
    return status === 401 ? "Apple does not accept the key: check the issuer ID and the key ID. It must be a team key."
      : status === 403 ? "Apple refuses the sales numbers: the key needs the role Sales and Reports."
        : status ? "Apple does not know this vendor number." : "Apple does not answer right now. Try again.";
  }
  if (!credentials.store(KEY, JSON.stringify(a))) return "The vault did not take it.";
  log("HQ: App Store Connect connected");
  return true;
}
