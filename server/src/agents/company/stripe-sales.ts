import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { credentials, instance, isoLocal, log, paths, readJson, writeJson } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { outreach } from "@avs/mail";
import { ceoFiles, notify } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { recordOutside } from "../units/outside.js";
import { unitNow } from "../units/settings.js";
import { productForLink } from "./products.js";

/**
 * Sales the shell sees itself: with a restricted Stripe key that may only read (keychain avs-stripe-read, or another entry
 * named in stripe_sales_key in config/instance.json) it asks Stripe every few minutes for paid checkouts, from payment
 * links too; it only reads, whatever else the key may. A new sale wakes the CEO and tells the founder, and the
 * paying customers count from it, so nobody has to enter them. Agents never get the key.
 */

export const KEY = "stripe-read";
const API = "https://api.stripe.com/v1/checkout/sessions";
export type Sale = { time: string; amount: number; currency: string; product: string; customer: string; link: string | null;
  project?: string; product_folder?: string; delivered?: string; delivery_problem?: string };
type Book = { last: number; sales: Record<string, Sale>; pending?: Record<string, number>; pending_reconciled?: boolean;
  unreconciled?: string[]; failing?: boolean; links?: Record<string, string> };
const bookFile = () => join(paths.state, "stripe_sales.json");

export const stripeSales = {
  everySeconds: 600,
  lastCheck: 0,
  /** One page of checkout sessions created after the given second; tests replace it. */
  async page(key: string, after: number, startingAfter?: string): Promise<{ data: Record<string, unknown>[]; has_more: boolean }> {
    const q = new URLSearchParams({ limit: "100", "created[gt]": String(after), "expand[]": "data.line_items" });
    if (startingAfter) q.set("starting_after", startingAfter);
    const r = await fetch(`${API}?${q}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new StripeRefused(r.status, `Stripe answered ${r.status}: ${String((j.error as Record<string, unknown> | undefined)?.message ?? "").slice(0, 160)}`);
    return j as { data: Record<string, unknown>[]; has_more: boolean };
  },
  /** The address of a payment link (buy.stripe.com/...); tests replace it. */
  async linkUrl(key: string, id: string): Promise<string> {
    const r = await fetch(`https://api.stripe.com/v1/payment_links/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(30_000) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new StripeRefused(r.status, `Stripe answered ${r.status} for the payment link`);
    return String(j.url ?? "");
  },
};

/** How a paid product reaches its buyer; tests replace it. */
export const saleDelivery = {
  send: (to: string, subject: string, text: string, files: [string, Buffer][]): Promise<string> => outreach.deliveryMail(to, subject, text, files),
};

export class StripeRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The key: avs-stripe-read, otherwise the entry from instance.json. */
function salesKey(): string | null {
  const other = instance.values.stripe_sales_key;
  const own = credentials.get(KEY);
  if (own || !other) return own;
  const key = credentials.keychain(other.service, other.account);
  if (!key) log(`Stripe sales: keychain entry ${other.service} not readable (missing, or macOS waits for approval)`);
  return key;
}

export const sales = (): Record<string, Sale> => readJson<Book>(bookFile(), { last: 0, sales: {} }).sales;

const money = (s: Pick<Sale, "amount" | "currency">) => `${(s.amount / 100).toFixed(2)} ${s.currency.toUpperCase()}`;

function saleOf(x: Record<string, unknown>): Sale {
  const items = ((x.line_items as Record<string, unknown> | undefined)?.data ?? []) as Record<string, unknown>[];
  const details = (x.customer_details ?? {}) as Record<string, unknown>;
  const meta = (x.metadata ?? {}) as Record<string, unknown>;
  return { time: isoLocal(new Date(Number(x.created) * 1000)), amount: Number(x.amount_total ?? 0), currency: String(x.currency ?? ""),
    product: items.map((i) => String(i.description ?? "")).filter(Boolean).join(", ") || "unnamed product",
    customer: String(details.email ?? x.customer ?? x.id), link: typeof x.payment_link === "string" ? x.payment_link : null,
    ...(typeof meta.project === "string" && meta.project ? { project: meta.project } : {}) };
}

/** The company's project folder a checkout names in its metadata (project = folder name), or null. */
function projectFolder(name: string | undefined): string | null {
  if (!name) return null;
  return companyProjects.projectFolders().find((f) => basename(f) === name && dirname(f) === companyProjects.root()) ?? null;
}

/**
 * Reads new paid checkouts. The first reading only takes in what was sold before (the last 90 days) without waking
 * anyone. Returns how many new sales it found.
 */
export async function checkSales(): Promise<number> {
  if (Date.now() / 1000 - stripeSales.lastCheck < stripeSales.everySeconds) return 0;
  stripeSales.lastCheck = Date.now() / 1000; // also without a key: the keychain is asked at most every few minutes
  const key = salesKey();
  if (!key) return 0;
  const book = readJson<Book>(bookFile(), { last: 0, sales: {} });
  const first = !book.last;
  const reconcile = !first && !book.pending_reconciled;
  const previousLast = book.last;
  const pending = { ...book.pending };
  const unreconciled = new Set(book.unreconciled ?? []);
  const after = first || reconcile ? Math.floor(Date.now() / 1000) - 90 * 86_400
    : Math.min(book.last - 1, ...Object.values(pending).map((created) => created - 1));
  const found: [string, Sale][] = [];
  try {
    let next: string | undefined;
    while (true) {
      const p = await stripeSales.page(key, after, next);
      for (const x of p.data) {
        const id = String(x.id);
        const created = Number(x.created);
        book.last = Math.max(book.last, created);
        if (x.payment_status === "paid") {
          const wasPending = id in pending;
          delete pending[id];
          if (!book.sales[id] && reconcile && created <= previousLast && !wasPending) unreconciled.add(id);
          else if (!book.sales[id] && !unreconciled.has(id)) found.push([id, saleOf(x)]);
        } else if (x.status === "expired") delete pending[id];
        else if (x.payment_status === "unpaid") pending[id] = created;
      }
      if (!p.has_more || !p.data.length) break;
      const last = String(p.data.at(-1)!.id);
      if (last === next) throw new Error("Stripe pagination did not advance");
      next = last;
    }
  } catch (e) {
    log(`Stripe sales not readable: ${(e as Error).message}`);
    if (e instanceof StripeRefused && [401, 403].includes(e.status) && !book.failing) {
      book.failing = true;
      writeJson(bookFile(), book);
      notify("The shell can no longer read sales from Stripe: the key is not valid any more or may not read Checkout Sessions. "
        + "Store a new restricted read key (keychain avs-stripe-read).", "problem");
    }
    return 0;
  }
  delete book.failing;
  book.pending = pending;
  book.pending_reconciled = true;
  book.unreconciled = [...unreconciled];
  if (reconcile && unreconciled.size) log(`Stripe sales: ${unreconciled.size} older paid sessions need reconciliation; no automatic delivery was attempted`);
  if (!book.last) book.last = after;
  if (first) {
    for (const [id, s] of found) book.sales[id] = s;
    writeJson(bookFile(), book);
    countCustomers(book);
    log(`Stripe sales read for the first time: ${found.length} paid in the last 90 days`);
    return 0;
  }
  // New sales are booked before delivery, so a crash in between never delivers twice.
  for (const [id, s] of found) book.sales[id] = s;
  writeJson(bookFile(), book);
  countCustomers(book);
  for (const [id, s] of found.sort(([, a], [, b]) => a.time.localeCompare(b.time))) {
    const outcome = await deliverSale(key, book, s);
    book.sales[id] = s;
    writeJson(bookFile(), book);
    const text = `Sale through Stripe: ${s.product} for ${money(s)}, customer ${s.customer}.`;
    log(`${text} ${outcome}`);
    notify(`${text} ${outcome}`, s.delivery_problem ? "problem" : "done");
    deliver("shell", "ceo", s.delivered ? `${text} ${outcome} Check whether anything else is owed to the customer.`
      : `${text} ${outcome} Make sure the customer gets what they paid for.`, true);
  }
  return found.length;
}

/** Address of a sale's payment link, from the book or from Stripe. */
async function linkAddress(key: string, book: Book, id: string): Promise<string | null> {
  book.links ??= {};
  if (!book.links[id]) {
    try {
      book.links[id] = await stripeSales.linkUrl(key, id);
    } catch (e) {
      log(`Stripe payment link ${id} not readable: ${(e as Error).message}`);
      return null;
    }
  }
  return book.links[id] || null;
}

/**
 * Delivers a new sale if its payment link belongs to a product with a sale.json; a project's own checkout it only assigns
 * to the project. Returns the sentence for the reports.
 */
async function deliverSale(key: string, book: Book, s: Sale): Promise<string> {
  if (!s.link) {
    // a checkout a project created itself (metadata project = its folder): the project delivers, with the keys it was given
    const folder = projectFolder(s.project);
    if (!folder) return "It did not come through a payment link, so the shell did not deliver anything.";
    s.product_folder = folder;
    return `The project ${basename(folder)} sold it through its own checkout; the project delivers it itself, the shell did not.`;
  }
  const url = await linkAddress(key, book, s.link);
  const hit = url ? productForLink(url) : null;
  if (!hit) return "No product for sale names this payment link in its sale.json, so the shell did not deliver anything.";
  const [product, setup] = hit;
  s.product_folder = product.folder;
  if (!s.customer.includes("@")) {
    s.delivery_problem = "Stripe gave no email address";
    return `Not delivered: ${s.delivery_problem}.`;
  }
  try {
    const files = setup.files.map((f) => [basename(f), readFileSync(join(product.folder, f))] as [string, Buffer]);
    await saleDelivery.send(s.customer, setup.subject, setup.message, files);
    s.delivered = isoLocal(unitNow());
    recordOutside("Shell", `Delivered ${product.name} to the buyer ${s.customer}`, "person");
    return `The shell delivered ${product.name} to the buyer by mail${files.length ? ` with ${files.length} file(s)` : ""}.`;
  } catch (e) {
    s.delivery_problem = (e as Error).message.slice(0, 200);
    return `Automatic delivery of ${product.name} failed (${s.delivery_problem}); the buyer has nothing yet.`;
  }
}

/** Paying customers from Stripe; the shell only raises the number, a higher one from the CEO stays. */
function countCustomers(book: Book): void {
  const customers = new Set(Object.values(book.sales).map((s) => s.customer)).size;
  const metrics = readJson<Record<string, { value: number; evidence: string; since: string }>>(ceoFiles.metrics, {});
  if (customers <= (metrics.paying_customers?.value ?? 0)) return;
  metrics.paying_customers = { value: customers, evidence: `Stripe: ${Object.keys(book.sales).length} paid checkouts from ${customers} customers`,
    since: isoLocal(unitNow(), "minutes") };
  writeJson(ceoFiles.metrics, metrics);
}

/** For the channel line: sales and turnover by currency of the last days. */
export function salesLine(since: string, all: Record<string, Sale> = sales(), name = "Stripe sales"): string {
  const recent = Object.values(all).filter((s) => s.time >= since);
  if (!recent.length) return `${name}: 0`;
  const sum: Record<string, number> = {};
  for (const s of recent) sum[s.currency] = (sum[s.currency] ?? 0) + s.amount;
  const products: Record<string, number> = {};
  for (const s of recent) products[s.product] = (products[s.product] ?? 0) + 1;
  return `${name}: ${recent.length} (${Object.entries(sum).map(([c, a]) => money({ amount: a, currency: c })).join(", ")}; `
    + `${Object.entries(products).map(([p, n]) => `${p} ${n}`).join(", ")})`;
}
