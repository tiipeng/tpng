import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { credentials, isoLocal, log, paths, readJson, writeJson } from "@avs/core";
import { ceoFiles, notify } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { unitNow } from "../units/settings.js";
import { appStoreSales } from "./app-store.js";
import { forSale, SALE_FILE, saleSetup, type GumroadSetup } from "./products.js";
import { sales as stripeBook, type Sale } from "./stripe-sales.js";

/**
 * Gumroad as the company's own checkout for the whole world: Gumroad is the merchant of record, so it takes the payment,
 * handles sales tax and VAT in every country and delivers the files. A product for sale whose sale.json says
 * "checkout": "gumroad" is created, updated and published by the shell with the access token of the company's seller
 * account (keychain avs-gumroad); the agents never see the token and need no sign-in. The shell then reads the sales
 * every few minutes like those from Stripe: a new one wakes the CEO, tells the founder and counts.
 */

export const KEY = "gumroad";
const API = "https://api.gumroad.com/v2";
/** Gumroad takes uploads in parts of 100 MB. */
const PART = 100 * 1024 * 1024;
export const MAX_BYTES = 2 * 1024 * 1024 * 1024;

type Product = { id: string; url: string; hash: string; synced: string; problem?: string; told?: string };
type Book = { products: Record<string, Product>; sales: Record<string, Sale>; after?: string; failing?: boolean };
const bookFile = () => join(paths.state, "gumroad.json");
const book = (): Book => readJson<Book>(bookFile(), { products: {}, sales: {} });

export class GumroadRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The calls to Gumroad; tests replace them. The token goes in the header, never in an address. */
export const gumroadApi = {
  everySeconds: 300,
  lastCheck: 0,
  async call(token: string, method: string, path: string, form: [string, string][] = []): Promise<Record<string, unknown>> {
    const body = new URLSearchParams(form);
    const get = method === "GET";
    const r = await fetch(`${API}${path}${get && form.length ? `?${body}` : ""}`, { method, body: get ? undefined : body,
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok || j.success === false) throw new GumroadRefused(r.status, `Gumroad answered ${r.status}: ${String(j.message ?? "").slice(0, 200)}`);
    return j;
  },
  /** Puts one part of a file to its presigned address; returns the ETag. */
  async put(url: string, bytes: Buffer): Promise<string> {
    const r = await fetch(url, { method: "PUT", body: new Uint8Array(bytes), signal: AbortSignal.timeout(600_000) });
    if (!r.ok) throw new Error(`upload answered ${r.status}`);
    return r.headers.get("etag") ?? "";
  },
};

/** Sales from Stripe, Gumroad and the App Store together, for the numbers. */
export const allSales = (): Record<string, Sale> => ({ ...stripeBook(), ...book().sales, ...appStoreSales() });

/** The Gumroad product of a project folder, once the shell created it. */
export const gumroadProduct = (folder: string): Product | null => book().products[folder] ?? null;

let configured: { at: number; value: boolean } | null = null;
/** Whether the founder stored the token; asked at most every ten minutes. */
export function gumroadReady(): boolean {
  if (!configured || Date.now() - configured.at > 600_000) configured = { at: Date.now(), value: Boolean(credentials.get(KEY)) };
  return configured.value;
}
export const forgetGumroadReady = (): void => {
  configured = null;
};

/** What changes the product: sale.json and the size and time of every file. */
function fingerprint(folder: string, s: GumroadSetup): string {
  const h = createHash("sha256").update(readFileSync(join(folder, SALE_FILE)));
  for (const f of s.files) {
    const st = statSync(join(folder, f));
    h.update(`${f}:${st.size}:${st.mtimeMs}`);
  }
  return h.digest("hex").slice(0, 16);
}

async function upload(token: string, path: string): Promise<string> {
  const bytes = readFileSync(path);
  const p = await gumroadApi.call(token, "POST", "/files/presign", [["filename", basename(path)], ["file_size", String(bytes.length)]]);
  const parts = (p.parts ?? []) as { part_number: number; presigned_url: string }[];
  const done: [string, string][] = [["upload_id", String(p.upload_id)], ["key", String(p.key)]];
  for (const part of parts) {
    const etag = await gumroadApi.put(part.presigned_url, bytes.subarray((part.part_number - 1) * PART, part.part_number * PART));
    done.push(["parts[][part_number]", String(part.part_number)], ["parts[][etag]", etag]);
  }
  const c = await gumroadApi.call(token, "POST", "/files/complete", done);
  return String(c.file_url);
}

/** Creates or updates one product; returns what to tell the CEO. */
async function syncProduct(token: string, folder: string, name: string, s: GumroadSetup, old: Product | undefined, hash: string): Promise<Product> {
  const form: [string, string][] = [["name", s.name], ["description", s.description], ["price", String(s.price_cents)],
    ["price_currency_type", s.currency]];
  if (s.summary) form.push(["custom_summary", s.summary]);
  for (const f of s.files) form.push(["files[][url]", await upload(token, join(folder, f))]);
  const r = old ? await gumroadApi.call(token, "PUT", `/products/${encodeURIComponent(old.id)}`, form)
    : await gumroadApi.call(token, "POST", "/products", [["native_type", "digital"], ...form]);
  const p = (r.product ?? {}) as Record<string, unknown>;
  const id = String(p.id ?? old?.id ?? "");
  let warning = typeof r.warning === "string" ? r.warning : "";
  if (old && p.published === false) {
    // an update keeps an unpublished product unpublished; it goes live once publishing is possible
    await gumroadApi.call(token, "PUT", `/products/${encodeURIComponent(id)}/enable`).catch((e: Error) => { warning = e.message; });
  }
  const url = String(p.short_url ?? old?.url ?? "");
  log(`Gumroad: ${name} ${old ? "updated" : "created"} (${url})${warning ? `, ${warning}` : ""}`);
  return { id, url, hash, synced: isoLocal(unitNow(), "minutes"), ...(warning ? { problem: warning } : {}) };
}

/** Puts every product for sale with a Gumroad sale.json on Gumroad, or brings it up to date. */
export async function syncGumroad(token: string): Promise<void> {
  const b = book();
  for (const p of Object.values(forSale())) {
    if (existsSync(join(paths.state, "PAUSE"))) break;
    const s = saleSetup(p.folder);
    if (!s || typeof s !== "object" || !("checkout" in s)) continue;
    const hash = fingerprint(p.folder, s);
    const old = b.products[p.folder];
    if (old?.hash === hash) continue;
    const prior = old?.id ? old : undefined; // after a failed first try there is nothing to update yet
    try {
      const now = await syncProduct(token, p.folder, p.name, s, prior, hash);
      b.products[p.folder] = now;
      writeJson(bookFile(), b);
      const live = now.problem ? `saved on Gumroad, but not live yet: ${now.problem}` : `live on Gumroad: ${now.url}`;
      deliver("shell", "ceo", `${p.name} is ${live}. Gumroad takes the payment in every country, handles the taxes and delivers `
        + "the files; the shell counts every sale. Link the page and the posts to it.", true);
      notify(`${p.name} is ${live}`, now.problem ? "problem" : "done");
    } catch (e) {
      const problem = (e as Error).message.slice(0, 300);
      log(`Gumroad: ${p.name} not synced: ${problem}`);
      b.products[p.folder] = { ...(old ?? { id: "", url: "", synced: "" }), hash, problem };
      writeJson(bookFile(), b);
      deliver("shell", "ceo", `${p.name} could not go on Gumroad: ${problem}. Fix ${SALE_FILE} in its folder; the shell tries again `
        + "when it changes.", true);
    }
  }
}

function saleOf(x: Record<string, unknown>, folders: Record<string, string>): Sale {
  const folder = folders[String(x.product_id ?? "")];
  return { time: isoLocal(new Date(String(x.created_at))), amount: Number(x.price ?? 0), currency: String(x.currency ?? "usd"),
    product: String(x.product_name ?? "unnamed product"), customer: String(x.email ?? x.purchase_email ?? x.id), link: null,
    ...(folder ? { product_folder: folder, delivered: "by Gumroad" } : {}) };
}

/** Reads new sales. The first reading takes in what was sold before without waking anyone. Returns how many are new. */
export async function readGumroadSales(token: string): Promise<number> {
  const b = book();
  const first = !b.after;
  const day = (d: Date) => isoLocal(d).slice(0, 10);
  const after = b.after ?? day(new Date(Date.now() - 90 * 86_400_000));
  const folders = Object.fromEntries(Object.entries(b.products).map(([f, p]) => [p.id, f]));
  const found: [string, Sale][] = [];
  let key = "";
  do {
    const j = await gumroadApi.call(token, "GET", "/sales", [["after", after], ...(key ? [["page_key", key] as [string, string]] : [])]);
    for (const x of (j.sales ?? []) as Record<string, unknown>[]) {
      const id = `gumroad-${String(x.id)}`;
      // refunds, chargebacks and free downloads (a test at 0 with a discount code) are no revenue
      if (b.sales[id] || x.refunded || x.chargedback || x.test === true || !Number(x.price)) continue;
      found.push([id, saleOf(x, folders)]);
    }
    key = typeof j.next_page_key === "string" ? j.next_page_key : "";
  } while (key);
  for (const [id, s] of found) b.sales[id] = s;
  b.after = day(new Date(Date.now() - 2 * 86_400_000)); // the API filters by date; two days back misses nothing at a day's edge
  writeJson(bookFile(), b);
  countCustomers();
  if (first) {
    log(`Gumroad sales read for the first time: ${found.length} in the last 90 days`);
    return 0;
  }
  for (const [, s] of found.sort(([, a], [, z]) => a.time.localeCompare(z.time))) {
    const text = `Sale through Gumroad: ${s.product} for ${(s.amount / 100).toFixed(2)} ${s.currency.toUpperCase()}, customer ${s.customer}. `
      + "Gumroad delivered the files.";
    log(text);
    notify(text, "done");
    deliver("shell", "ceo", `${text} Check whether anything else is owed to the customer.`, true);
  }
  return found.length;
}

/** Paying customers from Stripe, Gumroad and the App Store (which names no buyer: each sale counts as one); the shell only raises the number. */
export function countCustomers(): void {
  const all = Object.values(allSales());
  const customers = new Set(all.map((s) => s.customer)).size;
  const metrics = readJson<Record<string, { value: number; evidence: string; since: string }>>(ceoFiles.metrics, {});
  if (customers <= (metrics.paying_customers?.value ?? 0)) return;
  metrics.paying_customers = { value: customers, evidence: `Stripe, Gumroad and App Store: ${all.length} sales from ${customers} customers`,
    since: isoLocal(unitNow(), "minutes") };
  writeJson(ceoFiles.metrics, metrics);
}

/** One round: products up, unless the founder paused, then sales in; at most every few minutes, and nothing without the token. */
export async function gumroadRound(): Promise<void> {
  if (Date.now() / 1000 - gumroadApi.lastCheck < gumroadApi.everySeconds) return;
  gumroadApi.lastCheck = Date.now() / 1000;
  const token = credentials.get(KEY);
  if (!token) return;
  try {
    await syncGumroad(token);
    await readGumroadSales(token);
    const b = book();
    if (b.failing) {
      delete b.failing;
      writeJson(bookFile(), b);
    }
  } catch (e) {
    log(`Gumroad not reachable: ${(e as Error).message}`);
    const b = book();
    if (e instanceof GumroadRefused && e.status === 401 && !b.failing) {
      b.failing = true;
      writeJson(bookFile(), b);
      notify(`The shell can no longer reach Gumroad: the access token is not valid any more. Store a new one (vault entry ${credentials.entry(KEY)}).`, "problem");
    }
  }
}
