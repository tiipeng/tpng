import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, expandHome, folder, instance, localDate, now, paths, readJson, readJsonLines } from "@avs/core";
import { mask } from "@avs/runtimes";

/**
 * Another company this one reports on (`observes.home` in instance.json: that installation's AVS_HOME). The shell
 * reads that installation's records, read only, and writes one account per day into data/observed/: its events (the
 * board's reports, its CEO's messages, what it needed from its founder, products done), how many mails it sent, the
 * founder's decisions by title and what changed in the shell both run on. Mail addresses, links outside its own domain,
 * handles, phone numbers, keys, local paths, its founder's name and accounts and the names of those it wrote to are removed. The agents never
 * get the other installation's folders, and nothing goes back: this account is all they see of it.
 */

/** Days written back from today; today and yesterday are written again at every refresh, older days only once. */
const DAYS = 14;
/** One event's text at most, after removal. */
const EVENT_CHARS = 4000;

type Updates = { time?: string; kind?: string; text?: string };
type Observed = { home: string; studio: string; founder: string[]; accounts: string[]; domain: string; own: string[]; names: string[] };

export const observedFolder = (): string => join(folder("data"), "observed");

const json = <T>(path: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
};

const domainOf = (address?: string): string => (address?.split("@")[1] ?? "").replace(/>.*/, "").trim().toLowerCase();

/** What the shell needs of the other installation to write and clean its account; null if none is named or found. */
export function observedCompany(): Observed | null {
  const named = instance.values.observes?.home;
  if (!named) return null;
  const home = expandHome(named);
  if (!existsSync(join(home, "config"))) return null;
  const ceo = json<{ studio?: string; founder?: string }>(join(home, "config", "ceo.json"), {});
  const inst = json<{ domain?: string; postiz_accounts?: Record<string, string>; github_account?: string; google_admin?: { subject?: string } }>(
    join(home, "config", "instance.json"), {});
  const sender = json<{ from?: string; reply_to?: string; gmail?: { address?: string }; own_senders?: string[] }>(join(home, "..", "founder", "sender.json"), {});
  const domain = (inst.domain ?? "").toLowerCase();
  const fullName = (sender.from ?? "").split(/[|<]/)[0].trim();
  // the founder's own accounts and domains outside the company's domain: the code account and the domains of their addresses
  const accounts = [inst.github_account ?? "", ...[inst.google_admin?.subject, sender.reply_to, sender.gmail?.address, ...(sender.own_senders ?? [])].map(domainOf)]
    .filter((a) => a.length >= 4 && a !== domain && !a.endsWith("." + domain));
  const pipeline = json<Record<string, { name?: string }>>(join(home, "state", "sales_pipeline.json"), {});
  const recipients = readJsonLines<{ to?: string }>(join(home, "state", "mails_sent.jsonl"), true)
    .map((m) => (m.to ?? "").split("<")[0].replace(/["']/g, "").trim()).filter((n) => n && !n.includes("@"));
  const names = [...new Set([...Object.values(pipeline).map((p) => p.name ?? ""), ...recipients])].filter((n) => n.trim().length >= 4);
  return { home, studio: ceo.studio ?? "the observed company", founder: [...new Set([fullName, ceo.founder ?? ""])].filter(Boolean),
    accounts: [...new Set(accounts)], domain, own: Object.values(inst.postiz_accounts ?? {}).map((a) => a.toLowerCase()), names };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A word that contains the name, so that a genitive, an account like name123 or a path part goes with it. */
const containing = (name: string) => new RegExp(`[\\p{L}\\p{N}_.'’-]*${escape(name)}[\\p{L}\\p{N}_.'’-]*`, "giu");
const word = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, "giu");

/** The text without what would reveal a private person, the founder or a key. */
export function clean(text: string, o: Pick<Observed, "founder" | "accounts" | "domain" | "own" | "names">): string {
  let t = mask(text);
  t = t.replace(/(?:\/Users|\/home)\/[^\s'"`)\]|,;]+/g, "[path]");
  t = t.replace(/https?:\/\/[^\s)\]>"'`]+/g, (url) => {
    const host = url.replace(/^https?:\/\//, "").split(/[/?#:]/)[0].toLowerCase();
    return o.domain && (host === o.domain || host.endsWith("." + o.domain)) ? url : "[link]";
  });
  t = t.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[address]");
  t = t.replace(/(^|[\s(“"'])@([A-Za-z0-9_.]{2,30})/g, (all, pre: string, handle: string) =>
    o.own.includes(handle.toLowerCase().replace(/\.$/, "")) ? all : `${pre}[handle]`);
  t = t.replace(/\+\d[\d ()-]{7,}\d/g, "[phone]");
  for (const account of o.accounts) t = t.replace(containing(account), "[the founder's account]");
  for (const name of [...o.names].sort((a, b) => b.length - a.length)) t = t.replace(word(name), "[a contact]");
  for (const name of [...o.founder].sort((a, b) => b.length - a.length)) t = t.replace(name.length >= 4 ? containing(name) : word(name), "the founder");
  return t;
}

/** What changed in the shell's code that day, one subject per commit. */
function shellChanges(day: string): string[] {
  const next = localDate(addDays(new Date(`${day}T12:00:00`), 1));
  const r = spawnSync("git", ["-C", paths.code, "log", `--since=${day} 00:00`, `--until=${next} 00:00`, "--format=%s"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.split("\n").filter(Boolean).reverse() : [];
}

/** The founder's decisions of that day, by number and title: the heading and the date line under it. */
function decisions(home: string, day: string): string[] {
  const text = existsSync(join(home, "history", "DECISIONS.md")) ? readFileSync(join(home, "history", "DECISIONS.md"), "utf8") : "";
  const [y, m, d] = day.split("-");
  const out: string[] = [];
  for (const part of text.split(/^## /m).slice(1)) {
    const [head, second = ""] = part.split("\n");
    const dated = second.trim().startsWith(`${d}.${m}.${y}`);
    if (!dated) continue;
    const title = [head.trim(), second.trim().slice(10).replace(/^\s*·\s*/, "")].filter(Boolean).join(" · ");
    out.push(title);
  }
  return out;
}

/** One day of the other company as Markdown. */
export function observedDay(o: Observed, day: string, changes: (day: string) => string[] = shellChanges): string {
  const events = readJsonLines<Updates>(join(o.home, "state", "updates.jsonl"), true).filter((u) => (u.time ?? "").startsWith(day));
  const mails = readJsonLines<{ time?: string }>(join(o.home, "state", "mails_sent.jsonl"), true).filter((m) => (m.time ?? "").startsWith(day)).length;
  // a contact with a person names them in free text: every line that reports one keeps only who did it
  const reached = readJsonLines<{ time?: string; text?: string; whom?: string }>(join(o.home, "state", "units", "outside.jsonl"), true)
    .filter((e) => (e.time ?? "").startsWith(day) && (e.whom === "person" || (e.text ?? "").startsWith("Mail to ")))
    .map((e) => (e.text ?? "").slice(0, 50)).filter((p) => p.length >= 20);
  const hide = (text: string) => text.split("\n").map((line) => {
    if (!reached.some((p) => line.includes(p))) return line;
    const who = /^\s*•?\s*\d\d:\d\d\s+[^:]{1,40}:/.exec(line);
    return who ? `${who[0]} reached a person (who and what removed)` : "(a contact with a person, removed)";
  }).join("\n");
  const lines = [`# ${o.studio} · ${day}`, "",
    "Written by the shell from that company's records, read only. Removed: mail addresses, links outside its domain, handles, "
    + "phone numbers, keys, local paths, its founder's name and accounts, the names of those it wrote to and what it reported of each contact with a person. Other names can remain.", "",
    "## Numbers", `- mails sent: ${mails}`, `- people reached (mails and messages): ${reached.length}`, `- events: ${events.length}`, "", "## Events"];
  lines.push(...(events.length ? events.map((u) => {
    const text = clean(hide(u.text ?? ""), o).replace(/\n+/g, " | ");
    return `- ${(u.time ?? "").slice(11, 16)} [${u.kind ?? "info"}] ${text.length > EVENT_CHARS ? text.slice(0, EVENT_CHARS) + " …" : text}`;
  }) : ["- none"]));
  const own = decisions(o.home, day).map((d) => "- " + clean(d, o));
  if (own.length) lines.push("", "## The founder's decisions (titles)", ...own);
  const code = changes(day).map((c) => "- " + clean(c, o));
  if (code.length) lines.push("", "## Changes to the shell (the code this company and you run on)", ...code);
  return lines.join("\n") + "\n";
}

/** Writes the account of the last days; at most once an hour. */
export function refreshObserved(changes: (day: string) => string[] = shellChanges): void {
  const o = observedCompany();
  if (!o) return;
  const dir = observedFolder();
  const stamp = join(paths.state, "observed.json");
  const last = readJson<{ time?: number }>(stamp, {}).time ?? 0;
  if (now().getTime() - last < 3_600_000 && existsSync(dir)) return;
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < DAYS; i++) {
    const day = localDate(addDays(now(), -i));
    const file = join(dir, `${day}.md`);
    if (i < 2 || !existsSync(file)) writeFileSync(file, observedDay(o, day, changes));
  }
  writeFileSync(stamp, JSON.stringify({ time: now().getTime() }));
}

/** The lines for a block: which company the account is about and where it is. Empty without an observed company. */
export function observedLines(): string[] {
  const o = observedCompany();
  if (!o) return [];
  const dir = observedFolder();
  const days = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : [];
  return ["", `## The company you report on: ${o.studio}`,
    `- The shell writes one account per day of it into ${dir} (${days.length ? "newest " + days[days.length - 1] : "none yet"}): `
    + "its numbers, its events (board reports, its CEO's messages, what it needed from its founder), the founder's decisions "
    + "by title and what changed in the shell. Removed: mail addresses, links outside its domain, handles, phone numbers, keys, "
    + "local paths, its founder's name and accounts and the names of those it wrote to; other names can remain.",
    "- You only read it: nothing you do reaches that company through the shell."];
}
