import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { addHours, gitLines, isoLocal, log, now, parseIso, paths, readJson, writeJson } from "@avs/core";
import { companyProjects, hasOwnAddresses, isCompanyProject, projectAddress, website } from "@avs/hosting";
import { planState } from "../buildplan.js";
import { allIdeas } from "../ideas.js";
import { plans, projects } from "../plans.js";
import { notify } from "../ceo/settings.js";
import { gumroadProduct, gumroadReady, MAX_BYTES as GUMROAD_BYTES } from "./gumroad.js";
import { deliver } from "../units/messages.js";
import { posts } from "../units/posts.js";
import { settings, unitNow } from "../units/settings.js";

/**
 * Products for sale. A product is done when the requirements engineer has accepted it ("Accepted: yes" in its build
 * plan); from then on it is for sale. Sales works only while at least one product is for sale.
 *
 * A product sells itself with a sale.json in its project folder: the Stripe payment link of its page and what the buyer
 * gets. The shell then delivers every paid checkout of that link by mail right away, and the product card shows page,
 * visits, sales and posts per product. Or, once the founder stored the Gumroad token, "checkout": "gumroad" with name,
 * price and files: the shell puts the product on Gumroad itself (gumroad.ts), which sells it worldwide and delivers.
 */

export interface ForSale {
  name: string;
  folder: string;
  since: string;
}

/** What the company writes into sale.json in the project folder. */
export interface SaleSetup {
  payment_link: string;
  subject: string;
  message: string;
  files: string[];
}

/** The same file for a product Gumroad sells: the shell creates and publishes it there. */
export interface GumroadSetup {
  checkout: "gumroad";
  name: string;
  price_cents: number;
  currency: string;
  description: string;
  summary: string;
  files: string[];
}

export const SALE_FILE = "sale.json";
/** Resend takes 40 MB per mail, base64 included. */
export const DELIVERY_BYTES = 25_000_000;

const file = () => join(paths.state, "for_sale.json");
export const forSale = (): Record<string, ForSale> => readJson<Record<string, ForSale>>(file(), {});

/** The name the company gave the project, otherwise its folder name. */
export function productName(folder: string): string {
  const named = Object.entries(readJson<Record<string, string>>(companyProjects.registry(), {})).find(([, f]) => f === folder);
  return named ? named[0] : basename(folder);
}

const STRIPE_HELP = `${SALE_FILE} in the project folder: {"payment_link": "https://buy.stripe.com/...", "subject": "...", `
  + `"message": "...", "files": ["deliver/..."]}. The shell then mails every buyer of that link message and files right away.`;
const GUMROAD_HELP = `For buyers in every country: {"checkout": "gumroad", "name": "...", "price_cents": 1900, "currency": "usd", `
  + `"description": "<p>what the buyer gets, HTML</p>", "summary": "one line", "files": ["deliver/..."]} as ${SALE_FILE}. The shell `
  + "puts the product on the company's Gumroad account itself, without a sign-in, keeps it up to date when the file changes and "
  + "tells you its link; Gumroad takes the payment, handles the taxes of every country and delivers the files.";
/** How a product sells itself; the Gumroad way only once the founder stored its token. */
export const saleHelp = (): string => (gumroadReady() ? `${STRIPE_HELP} ${GUMROAD_HELP}` : STRIPE_HELP);

/** Marks an accepted product as for sale and tells the CEO, the units that sell or work on their own, and the founder. False if it already was. */
export function markForSale(folder: string, how = "was accepted by requirements"): boolean {
  const all = forSale();
  if (folder in all) return false;
  const name = productName(folder);
  all[folder] = { name, folder, since: isoLocal(unitNow(), "minutes") };
  writeJson(file(), all);
  notify(`${name} is accepted and ready to sell.`, "done");
  deliver("shell", "ceo", `${name} ${how} and is ready to sell (${folder}). Put it into HANDBOOK.md `
    + "under what we sell, with target group, scope, price and limits, and conduct the sale. If buyers can pay on its page, "
    + `have ${saleHelp()}`, true);
  const [, bs] = settings();
  for (const [n, v] of Object.entries(bs)) {
    if (v.active && (v.pipeline || v.self_directed)) {
      deliver("shell", n, `${name} is accepted and ready to sell: ${folder}${hasOwnAddresses() ? `, page ${projectAddress(folder)}` : ""}. Read docs/BRIEF.md `
        + "there and the handbook; then do your part so it finds its buyers.", true);
    }
  }
  return true;
}

const inside = (p: string, root: string) => p.startsWith(root + sep);

/** The product's sale.json, or the reason why the shell cannot deliver with it. Null if there is none. */
export function saleSetup(folder: string): SaleSetup | GumroadSetup | string | null {
  const path = join(folder, SALE_FILE);
  if (!existsSync(path)) return null;
  const raw = readJson<Record<string, unknown> | null>(path, null);
  if (!raw || typeof raw !== "object") return `${SALE_FILE} is not valid JSON`;
  if (raw.checkout === "gumroad") return gumroadSetup(folder, raw);
  const link = String(raw.payment_link ?? "").trim();
  if (!/^https:\/\/buy\.stripe\.com\/\S+$/.test(link)) return "payment_link must be a Stripe payment link (https://buy.stripe.com/...)";
  const message = String(raw.message ?? "").trim();
  if (message.length < 20) return "message must say the buyer what they get and how to use it";
  const files = Array.isArray(raw.files) ? raw.files.map(String) : [];
  const bytes = fileBytes(folder, files);
  if (typeof bytes === "string") return bytes;
  if (bytes > DELIVERY_BYTES) return `the files together are larger than ${DELIVERY_BYTES / 1_000_000} MB; deliver a link in message instead`;
  const subject = String(raw.subject ?? "").trim() || `Your purchase: ${forSale()[folder]?.name ?? productName(folder)}`;
  return { payment_link: link, subject, message, files };
}

/** The size of the files together, or why one of them cannot be delivered. */
function fileBytes(folder: string, files: string[]): number | string {
  let root: string;
  try {
    root = realpathSync(folder);
  } catch {
    return "the project folder is missing";
  }
  let bytes = 0;
  for (const f of files) {
    const p = join(folder, f);
    if (!existsSync(p)) return `file ${f} is missing`;
    const real = realpathSync(p);
    if (!inside(real, root) || !statSync(real).isFile()) return `file ${f} must be a file in the project folder`;
    bytes += statSync(real).size;
  }
  return bytes;
}

function gumroadSetup(folder: string, raw: Record<string, unknown>): GumroadSetup | string {
  if (!gumroadReady()) return "the Gumroad checkout is not set up yet (the founder stores its token once); use a Stripe payment link meanwhile";
  const name = String(raw.name ?? "").trim();
  if (!name) return "name is missing";
  const price = Number(raw.price_cents);
  if (!Number.isInteger(price) || price < 100) return "price_cents must be a whole number of cents, at least 100";
  const description = String(raw.description ?? "").trim();
  if (description.length < 40) return "description must tell the buyer what they get and how to use it";
  const files = Array.isArray(raw.files) ? raw.files.map(String) : [];
  if (!files.length) return "files must name what the buyer downloads";
  const bytes = fileBytes(folder, files);
  if (typeof bytes === "string") return bytes;
  if (bytes > GUMROAD_BYTES) return "the files together are larger than 2 GB";
  return { checkout: "gumroad", name, price_cents: price, currency: String(raw.currency ?? "usd").trim().toLowerCase() || "usd",
    description, summary: String(raw.summary ?? "").trim().slice(0, 300), files };
}

/** The product for sale whose sale.json names this payment link, with its setup. */
export function productForLink(url: string): [ForSale, SaleSetup] | null {
  for (const p of Object.values(forSale())) {
    const s = saleSetup(p.folder);
    if (s && typeof s === "object" && "payment_link" in s && s.payment_link === url) return [p, s];
  }
  return null;
}

/** One line per product for sale, for blocks and HQ. */
export const forSaleLines = (): string[] => Object.values(forSale()).map((p) => `${p.name} (${p.folder}), for sale since ${p.since.slice(0, 10)}`);

type Stats = { time: string; visits: Record<string, number>; homepage?: string; linked?: string[]; payable?: Record<string, boolean>; unpayable_since?: Record<string, string> };

/** Where a buyer can pay: a checkout, a payment link or a marketplace order page. */
const PAY = /buy\.stripe\.com|checkout\.stripe\.com|js\.stripe\.com|fiverr\.com\/|paypal\.com|gumroad\.com|lemonsqueezy\.com|itch\.io\/|payhip\.com/i;
/** How many pages of the product's own host the check follows from its page. */
const LINKED_PAGES = 10;

/** True if the page or one of the pages it links on the same host offers a way to pay; null if the page cannot be read. */
export async function offersPayment(page: string): Promise<boolean | null> {
  const html = await productStats.page(page);
  if (!html) return null;
  if (PAY.test(html)) return true;
  const host = new URL(page).hostname;
  const own = [...html.matchAll(/href="([^"#]+)/g)].map((m) => {
    try {
      return new URL(m[1], page);
    } catch {
      return null;
    }
  }).filter((u): u is URL => u !== null && u.hostname === host && !/\.(pdf|png|jpe?g|zip|csv|xlsx|svg|webp|mp4)$/i.test(u.pathname));
  for (const u of [...new Set(own.map((u) => u.origin + u.pathname))].slice(0, LINKED_PAGES)) {
    if (PAY.test(await productStats.page(u))) return true;
  }
  return false;
}
const statsFile = () => join(paths.state, "product_stats.json");

/**
 * Visits per product page from Cloudflare and the links on the homepage, read again at most every hour; tests replace
 * read and homepage.
 */
export const productStats = {
  hours: 1,
  read: (days: number): Promise<Record<string, number>> => website.visitsByHost(days),
  /** The homepage's address and HTML; empty text if it cannot be read. */
  async homepage(): Promise<[string, string]> {
    const address = `https://${website.config().domain}/`;
    const r = await fetch(address, { signal: AbortSignal.timeout(20_000) });
    return [address, r.ok ? await r.text() : ""];
  },
  /** A page's HTML; empty text if it cannot be read. */
  async page(address: string): Promise<string> {
    try {
      const r = await fetch(address, { signal: AbortSignal.timeout(20_000) });
      return r.ok ? await r.text() : "";
    } catch {
      return "";
    }
  },
};

/** Reads the visits of the last seven days per host and which product pages the homepage links, while products are for sale. */
export async function refreshProductStats(): Promise<void> {
  if (!Object.keys(forSale()).length) return;
  const old = readJson<Stats | null>(statsFile(), null);
  if (old && parseIso(old.time) > addHours(now(), -productStats.hours)) return;
  const fresh: Stats = { time: isoLocal(now()), visits: old?.visits ?? {} };
  try {
    fresh.visits = await productStats.read(7);
  } catch (e) {
    log(`Product visits not readable: ${(e as Error).message}`);
  }
  try {
    const [address, html] = await productStats.homepage();
    if (html) {
      fresh.homepage = address;
      fresh.linked = Object.values(forSale()).map((p) => new URL(projectAddress(p.folder)).hostname).filter((h) => html.includes(h));
    }
  } catch (e) {
    log(`Homepage not readable: ${(e as Error).message}`);
  }
  fresh.payable = { ...(old?.payable ?? {}) };
  fresh.unpayable_since = { ...(old?.unpayable_since ?? {}) };
  for (const p of Object.values(forSale())) {
    if (!isCompanyProject(p.folder) || !hasOwnAddresses()) continue;
    const page = projectAddress(p.folder);
    const host = new URL(page).hostname;
    const pays = await offersPayment(page);
    if (pays === null) continue;
    fresh.payable[host] = pays;
    if (pays) delete fresh.unpayable_since[host];
    else fresh.unpayable_since[host] ??= fresh.time;
  }
  writeJson(statsFile(), fresh);
}

/** What the outside view saw on a product page: {folder: {time, text}}. Written by the weekly outside view. */
export const outsideViewsFile = () => join(paths.state, "outside_views.json");
export const outsideViews = (): Record<string, { time: string; text: string }> =>
  readJson<Record<string, { time: string; text: string }>>(outsideViewsFile(), {});

export type SaleRow = { time: string; amount: number; currency: string; product_folder?: string; delivered?: string; delivery_problem?: string };

/** Days a product is for sale before the shell asks what changes when nobody buys. */
export const QUIET_DAYS = 7;
/** After this many days for sale without a single sale, the product's bet is over unless the CEO changes something big. */
export const BET_DAYS = 14;

/** Where a project stands: building (from brief to acceptance) or selling (accepted and for sale), with its numbers. */
export interface ProjectStatus {
  name: string;
  folder: string;
  page: string | null;
  phase: "building" | "selling";
  step: string;
  done: number;
  stories: number;
  milestones: number;
  reviewed: number;
  accepted: boolean;
  for_sale: string | null;
  plan: string | null;
  visits: number | null;
  sales: number;
  recent: number;
  turnover: string;
  posts: number;
  online: number;
  homepage: boolean | null;
  /** Whether its page, or a page it links, offers a way to pay; null while unknown. */
  payable: boolean | null;
  /** Since when the shell has seen its page without a way to pay. */
  unpayable_since: string | null;
  delivery: string;
  /** Days since the last commit while it is being built; null when it sells or has no commit. */
  still_days: number | null;
  /** For sale, but the CEO's plan has no open step for it. */
  no_plan: boolean;
  outside: { time: string; text: string } | null;
  quiet: boolean;
}

/** Where a Gumroad product stands, for the overview. */
function gumroadLine(folder: string): string {
  const g = gumroadProduct(folder);
  if (!g?.id) return g?.problem ? `Gumroad: not created, ${g.problem}` : "Gumroad: the shell puts it there within minutes";
  return g.problem ? `Gumroad ${g.url}, not live: ${g.problem}` : `sold and delivered by Gumroad at ${g.url}`;
}

/** Every project of the company with its phase and, once it sells, its numbers. Sales come from the caller (Stripe). */
/** From how many days without a commit a project being built stands still. */
export const stillSettings = { days: 2 };

/** Whole days since the last commit in a folder, or null without one. */
function daysSinceCommit(folder: string): number | null {
  const last = existsSync(join(folder, ".git")) ? gitLines(folder, "log", "-1", "--format=%cI")[0] : undefined;
  return last ? Math.floor((unitNow().getTime() - new Date(last).getTime()) / 86_400_000) : null;
}

/** The names and folders shown in HQ, without reading every project's plan or running git. */
export function projectFolders(sale = forSale()): Record<string, string> {
  const registry = readJson<Record<string, string>>(companyProjects.registry(), {});
  // the first product too (config/ceo.json), which the shell did not create; a company without a work folder has none
  for (const [name, folder] of Object.entries(projects())) if (folder && !Object.values(registry).includes(folder)) registry[name] = folder;
  for (const p of Object.values(sale)) if (!Object.values(registry).includes(p.folder)) registry[p.name] = p.folder;
  return registry;
}

export function projectStatuses(sales: Record<string, SaleRow>, since: string): ProjectStatus[] {
  const sale = forSale();
  const registry = projectFolders(sale);
  const queued = new Set(Object.values(allIdeas()).filter((i) => i.status === "waiting").map((i) => i.project));
  const stats = readJson<Stats | null>(statsFile(), null);
  const views = outsideViews();
  const allPosts = Object.values(posts());
  const ceoPlans = plans();
  return Object.entries(registry).map(([name, folder]) => {
    const s = existsSync(folder) ? planState(folder) : null;
    const page = isCompanyProject(folder) && hasOwnAddresses() ? projectAddress(folder) : null;
    const host = page ? new URL(page).hostname : null;
    const own = Object.values(sales).filter((x) => x.product_folder === folder);
    const sum: Record<string, number> = {};
    for (const x of own) sum[x.currency] = (sum[x.currency] ?? 0) + x.amount;
    const named = host ? allPosts.filter((x) => x.text.includes(host)) : [];
    const failed = own.filter((x) => x.delivery_problem).length;
    const setup = saleSetup(folder);
    const listed = folder in sale ? sale[folder].since : null;
    const recent = own.filter((x) => x.time >= since).length;
    const early = queued.has(folder) ? "waiting for engineering" : s?.brief ? "build plan being written" : "brief being written";
    const still = folder in sale || !s || s.accepted ? null : daysSinceCommit(folder);
    const step = folder in sale ? "for sale" : !s ? "folder missing" : s.accepted ? "accepted"
      : still !== null && still >= stillSettings.days ? `no commit for ${still} days` : !s.exists ? early
        : s.acceptance_due ? "waiting for acceptance" : s.to_review.length ? `${s.to_review[0]} in review` : "being built";
    const planned = ceoPlans[name]?.milestones?.some((m) => ["open", "running"].includes(m.status)) ?? false;
    return {
      name, folder, page, phase: folder in sale ? "selling" : "building", step,
      done: s?.done ?? 0, stories: s?.stories ?? 0, milestones: s?.milestones.length ?? 0,
      reviewed: s ? s.milestones.filter((m) => m.reviewed).length : 0, accepted: Boolean(s?.accepted), for_sale: listed,
      plan: s?.exists ? join(folder, "docs", "STORIES.md") : null,
      visits: host && stats ? stats.visits[host] ?? 0 : null, sales: own.length, recent,
      turnover: Object.entries(sum).map(([c, a]) => `${(a / 100).toFixed(2)} ${c.toUpperCase()}`).join(", ") || "0",
      posts: named.length, online: named.filter((x) => x.status === "online").length,
      homepage: host && stats?.linked ? stats.linked.includes(host) : null,
      payable: host && stats?.payable && host in stats.payable ? stats.payable[host] : null,
      unpayable_since: (host && stats?.unpayable_since?.[host]) || null,
      delivery: setup === null ? `no ${SALE_FILE}: buyers are not served automatically`
        : typeof setup === "string" ? `${SALE_FILE} not usable: ${setup}`
          : "checkout" in setup ? gumroadLine(folder)
            : `automatic delivery on, ${setup.files.length} file(s)${failed ? `, ${failed} delivery failed` : ""}`,
      still_days: still,
      no_plan: folder in sale && !planned,
      outside: views[folder] ?? null,
      quiet: Boolean(listed && listed <= since && recent === 0),
    };
  });
}

/**
 * The project overview for blocks: per project its phase, and per product for sale its page, visits of the last seven
 * days, sales through its payment link, posts that name its page, whether the homepage links it, delivery and what the
 * outside view saw last.
 */
export function projectOverviewLines(sales: Record<string, SaleRow>, since: string, forCeo = false): string[] {
  const all = projectStatuses(sales, since);
  if (!all.length) return [];
  const lines = ["", "## Projects (phase: building = brief to acceptance, selling = for sale; visits of the last 7 days with bots)"];
  for (const p of all) {
    if (p.phase === "building") {
      lines.push(`- ${p.name}: building, ${p.step}${p.stories ? ` (${p.done} of ${p.stories} stories, ${p.reviewed} of ${p.milestones} milestones reviewed)` : ""}`);
      continue;
    }
    const home = p.homepage === null ? "" : p.homepage ? " · linked on the homepage" : " · the homepage does not link its page";
    lines.push(`- ${p.name}: selling since ${p.for_sale!.slice(0, 10)} · ${p.page ?? p.folder} · ${p.visits ?? 0} visits · sales ${p.sales} `
      + `(${p.recent} in 7 days, ${p.turnover}) · ${p.posts} posts name the page (${p.online} online)${home} · ${p.delivery}`);
    if (p.no_plan) lines.push("  No plan has an open step for it.");
    if (p.payable === false) {
      const since = p.unpayable_since ? ` (seen so since ${p.unpayable_since.slice(0, 16).replace("T", " ")})` : "";
      lines.push(`  Its page shows no way to pay${since}: no checkout, payment link or order page on it or on the pages it links.`);
    }
    if (p.outside) lines.push(`  Outside view of ${p.outside.time.slice(0, 10)} (a stranger on the page, compared with what else there is): sent to you then.`);
    const over = p.for_sale && p.sales === 0 && p.for_sale <= isoLocal(addHours(unitNow(), -24 * BET_DAYS));
    if (forCeo && over) {
      lines.push(`  ${BET_DAYS} days for sale without a single sale: its bet is over. Stop it and put the work into the next product, `
        + "or change one big thing (what it does, its buyer, its price or where it is offered) and set a new end date in its plan.");
    } else if (forCeo && p.quiet) lines.push(`  No sale in the last ${QUIET_DAYS} days: what do you change so it sells, or do you stop it?`);
  }
  if (all.some((p) => p.phase === "selling" && saleSetup(p.folder) === null)) lines.push(`How: ${saleHelp()}`);
  else if (gumroadReady() && all.some((p) => p.phase === "selling" && !gumroadProduct(p.folder)?.id)) lines.push(`Worldwide checkout: ${GUMROAD_HELP}`);
  return lines;
}
