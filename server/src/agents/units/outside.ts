import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, addHours, isoLocal, localDate, parseIso, readJson, readJsonLines, readText, strftime } from "@avs/core";
import { inbox, mailFiles, outreach } from "@avs/mail";
import { mask } from "@avs/runtimes";
import type { OutsideEntry, UnitState } from "@avs/shared";
import { countsOutside, kind, NOT_COUNTED, serviceLog } from "../impact.js";
import { ceoFiles } from "../ceo/settings.js";
import { posts } from "./posts.js";
import { home, label, unitNow, unitToday, type Unit } from "./settings.js";

/** What the company did outside, whom it reached, and the tour the CEO reads at the start of a block. */

export const WHOM: Record<string, string> = { person: "reached directly", public: "public, where buyers read", reply: "reply from humans",
  entry: "entry or form" };
/** These count for the board's metric; an entry alone does not. */
export const REACHED = ["person", "public", "reply"];

export const ONLY_OUTSIDE = "Your order is only done when you have reached humans: a reply to someone, a mail, a message from the "
  + "company account, a post or offer where buyers read and search (community, marketplace, ad, post). A directory entry or "
  + "form alone does not count, and neither does a reasoned no or a report. Take the next step toward humans now. If you can "
  + "only do that with help, set state \"blocked\" and write in proof exactly what you need.";

export const outsidePath = (): string => join(home(), "outside.jsonl");

/** The monthly budget in GOAL.md: "N € a month" or "N € per month", in German "N € im Monat", "pro Monat" or "monatlich". */
export const BUDGET = /(\d+(?:[.,]\d+)?)(\s*€ (?:a month|per month|im Monat|pro Monat|monatlich))/g;

/** The monthly budget from GOAL.md (null without one) and what the company reported with an amount this month. */
export function monthBudget(): { month: number | null; spent: number } {
  const m = new RegExp(BUDGET.source).exec(existsSync(ceoFiles.goal) ? readFileSync(ceoFiles.goal, "utf8") : "");
  const month = strftime(unitNow(), "%Y-%m");
  const spent = readJsonLines<OutsideEntry>(outsidePath(), true).filter((e) => e.euro && e.time.startsWith(month))
    .reduce((s, e) => s + (e.euro ?? 0), 0);
  return { month: m ? Number(m[1].replace(",", ".")) : null, spent: Math.round(spent * 100) / 100 };
}

export function jsonlSince<T extends { time: string }>(path: string, since: string): T[] {
  return readJsonLines<T>(path).filter((e) => e.time > since);
}

/** Actions reaching the outside (everything in outside.jsonl except previews and mails to ourselves), optionally only by who. */
export function outsideActions(who: string | null = null, since = ""): OutsideEntry[] {
  return jsonlSince<OutsideEntry>(outsidePath(), since).filter((e) => !NOT_COUNTED.includes(kind(e.text)) && (who === null || e.who === who));
}

/**
 * Whom did an entry from outside.jsonl reach? A key from WHOM or null (counts nowhere). Mails to third parties reach a
 * human, posts an audience; older reports without this field count as an entry.
 */
export function whom(e: OutsideEntry): string | null {
  if (e.whom && e.whom in WHOM) return e.whom;
  const k = kind(e.text);
  if (k === "mail") return "person";
  if (k === "post") return "public";
  return e.text.startsWith("Reported:") ? "entry" : null;
}

/** Confirmations from directories we signed up to are not replies from humans. */
function listedDomains(all: OutsideEntry[]): Set<string> {
  return new Set(all.filter((e) => whom(e) === "entry").flatMap((e) => [...e.text.matchAll(/https?:\/\/([\w.-]+)/g)]
    .map((m) => m[1].toLowerCase().replace(/^www\./, ""))));
}

/** Whom we wrote to: full addresses for freemail, otherwise the company's domain. */
function writtenTo(): Set<string> {
  const out = new Set<string>();
  for (const z of outreach.lines<{ to?: string }>(mailFiles.sent)) {
    const to = String(z.to ?? "").toLowerCase();
    if (to.includes("@")) {
      const domain = to.slice(to.lastIndexOf("@") + 1);
      out.add(outreach.FREEMAIL.includes(domain) ? to : domain);
    }
  }
  return out;
}

/**
 * Reply mails from humans, newest first, as [head, address, arrival]. Only from people we wrote to (address or
 * company); not from us or the founder, no automated senders, no confirmations from directories we signed up to, the
 * same mail only once. Mail from strangers does not count here; a real inquiry counts when a unit reports it.
 */
export function replyMails(days = 14, all?: OutsideEntry[]): [inbox.Mail, string, Date][] {
  const own = inbox.ownership.ownAddresses().map((e) => e.toLowerCase());
  const asked = writtenTo();
  const directories = listedDomains(all ?? outsideActions());
  const limit = new Date(unitNow().getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const out: [inbox.Mail, string, Date][] = [];
  const seen = new Set<string>();
  for (const head of inbox.allMails().reverse()) {
    const source = String(head.from ?? "");
    const found = source.match(/[\w.+-]+@[\w.-]+/g) ?? [""];
    const addr = found[found.length - 1].toLowerCase();
    const company = addr.slice(addr.lastIndexOf("@") + 1);
    if (String(head.created_at ?? "").slice(0, 10) < limit || !addr || own.some((e) => source.toLowerCase().includes(e))
      || inbox.AUTOMATED.test(source) || !(asked.has(addr) || asked.has(company))
      || [...directories].some((d) => company === d || company.endsWith("." + d))) continue;
    const ident = head.message_id || `${addr}|${head.subject}|${String(head.created_at ?? "").slice(0, 16)}`;
    if (seen.has(ident)) continue;
    seen.add(ident);
    out.push([head, addr, inbox.arrival(head)]);
  }
  return out;
}

/** Counts per WHOM key for one day; the reported replies are joined by the reply mails. */
export function humansCounts(day: string): Record<string, number> {
  const all = outsideActions();
  const numbers: Record<string, number> = {};
  for (const e of all) if (e.time.startsWith(day)) numbers[String(whom(e))] = (numbers[String(whom(e))] ?? 0) + 1;
  const backDays = Math.round((parseIso(unitToday()).getTime() - parseIso(day).getTime()) / 86_400_000) + 2;
  numbers.reply = (numbers.reply ?? 0) + replyMails(Math.max(2, backDays), all).filter(([, , e]) => localDate(e) === day).length;
  for (const k of ["person", "public", "reply", "entry"]) numbers[k] ??= 0;
  return numbers;
}

/** Like humansCounts for the last days, oldest first; "outside" counts all actions reaching the outside. */
export function humansHistory(days: number): Record<string, Record<string, number>> {
  const all = outsideActions();
  const out: Record<string, Record<string, number>> = {};
  for (let i = days - 1; i >= 0; i--) out[localDate(addDays(unitNow(), -i))] = {};
  for (const e of all) {
    const d = out[e.time.slice(0, 10)];
    if (d) {
      const w = String(whom(e));
      d[w] = (d[w] ?? 0) + 1;
      d.outside = (d.outside ?? 0) + 1;
    }
  }
  for (const [, , arrival] of replyMails(days + 1, all)) {
    const d = out[localDate(arrival)];
    if (d) d.reply = (d.reply ?? 0) + 1;
  }
  return out;
}

/** The board's metric: humans reached and replies instead of actions, because directory forms reach nobody. */
export function outsideLine(): string {
  const h = humansCounts(unitToday());
  const g = humansCounts(localDate(addDays(unitNow(), -1)));
  return `Humans reached today: ${h.person} directly, ${h.public} publicly, ${h.reply} replies from humans (yesterday: `
    + `${g.person}, ${g.public}, ${g.reply}). Entries and forms do not count (today ${h.entry}). The board's metric.`;
}

const BLOCK = /^(\S+) (?:Unit (\w+), Block|CEO block) \S+ \(/; // only the start of a block

/** Blocks of the last hours next to what arrived outside, so the CEO sees effort and result side by side. */
export function effortLine(names: string[], bs: Record<string, Unit>, hours = 24): string {
  const limit = addHours(unitNow(), -hours);
  const since = isoLocal(limit);
  const blocks: Record<string, number> = {};
  for (const z of readText(serviceLog()).split("\n")) {
    const m = BLOCK.exec(z);
    if (m && m[1] >= since) blocks[m[2] || "ceo"] = (blocks[m[2] || "ceo"] ?? 0) + 1;
  }
  const all = outsideActions(null, since);
  const parts = [`CEO ${blocks.ceo ?? 0} blocks`];
  for (const n of names) {
    const v = bs[n];
    const reached = all.filter((e) => e.who === label(v) && REACHED.includes(String(whom(e)))).length;
    parts.push(`${label(v)} ${blocks[n] ?? 0} blocks, ${reached} humans reached`);
  }
  const replies = replyMails(2, all).filter(([, , e]) => e >= limit).length;
  const paying = readJson<Record<string, { value?: number }>>(ceoFiles.metrics, {}).paying_customers?.value ?? 0;
  return `Effort and result of the last ${hours} hours: ${parts.join("; ")}. Replies from humans: ${replies}, paying customers: ${paying}.`;
}

/** What the unit has done outside or submitted as a post since its order began. */
export function outsideSinceOrder(name: string, v: Unit, st: UnitState): number {
  const since = st.order_since ?? "";
  const submitted = Object.values(posts()).filter((p) => p.source === name && (p.time ?? "") > since && p.status !== "rejected").length;
  return outsideActions(label(v), since).filter((e) => REACHED.includes(String(whom(e)))).length + submitted;
}

/** The CEO sees, collected, what was delivered and done outside since its last block, instead of being woken by every report. */
export function tourText(names: string[], bs: Record<string, Unit>, since: string): string[] {
  const lines = [`Tour: what has happened since your last block (${since ? since.slice(5, 16).replace("T", " ") : "start"}). Get a picture `
    + "here first, then decide."];
  for (const n of names) {
    const fresh = jsonlSince<{ time: string; what: string; evidence: string }>(join(home(), n + "_results.jsonl"), since);
    lines.push(`- ${label(bs[n])}: ${fresh.slice(-5).map((e) => `${e.what.replace(/\.+$/, "").slice(0, 200)} (evidence: ${e.evidence.slice(0, 200)})`)
      .join("; ") || "nothing evidenced delivered"}.`);
  }
  const outside = jsonlSince<OutsideEntry>(outsidePath(), since);
  lines.push(outsideLine(), effortLine(names, bs), "Outside actions and reported expenses:" + (outside.length ? "" : " none."));
  lines.push(...outside.slice(-15).map((e) => `- ${e.time.slice(5, 16).replace("T", " ")} ${e.who}: ${e.text.slice(0, 200)}`));
  return lines;
}

/**
 * The shell collects the units' actions reaching the outside for the daily overview to the founder. whom: see WHOM.
 * euro: what it costs; from this the Zentrale shows the budget used.
 */
export function recordOutside(who: string, text: string, whomKey?: string | null, euro?: number | null): void {
  const entry: OutsideEntry = { time: isoLocal(unitNow()), who, text: mask(text) };
  if (whomKey) entry.whom = whomKey;
  if (typeof euro === "number" && euro > 0) entry.euro = Math.round(euro * 100) / 100;
  appendFileSync(outsidePath(), JSON.stringify(entry) + "\n");
}

/** Text about the last action reaching the outside that the shell saw. */
export function lastOutsideAction(): string {
  const entries = readJsonLines<OutsideEntry>(outsidePath()).filter((e) => countsOutside(e.text)); // previews and mails to us reach nobody
  if (!entries.length) return "none recorded";
  const e = entries[entries.length - 1];
  return `${e.time.slice(5, 16).replace("T", " ")}, ${e.who}: ${e.text.slice(0, 120)}`;
}

