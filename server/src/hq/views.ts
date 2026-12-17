import { TONES } from "../agents/company/tone.js";
import { ACTION_NAMES, ACTIONS, approvals, freedom, mailOf, openApprovals, presetOf, underWay, type Approval } from "../agents/company/freedom.js";
import { createHash } from "node:crypto";
import { de } from "./locales/de.js";
import { forgetWeekTokens, tokenCap, weekTokens } from "../agents/company/token-cap.js";
import { conversationLimit } from "../agents/company/conversation.js";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { addDays, credentials, folder, folderKey, isoLocal, localDate, parseIso, paths, readJson, serviceControl, SERVICES, strftime, today, writeJson } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { inbox, mailFiles, outreach } from "@avs/mail";
import { DEFAULT_RUNTIME, mask, RUNTIMES } from "@avs/runtimes";
import type { OutsideEntry } from "@avs/shared";
import { PLANNER, planState, REVIEWER, stories, type PlanState } from "../agents/buildplan.js";
import { founderFile } from "../agents/ceo/files.js";
import { ceoFiles, config, dialog, founderWords, state as ceoState, updatesFile, type CeoConfig } from "../agents/ceo/settings.js";
import { allIdeas, bookings, months } from "../agents/ideas.js";
import { dueEntries, pipeline } from "../agents/sales.js";
import { readTracks } from "../agents/tracks.js";
import { accesses, distributable } from "../agents/units/accesses.js";
import { weeklyGoal } from "../agents/units/goals.js";
import { channel, readInbox } from "../agents/units/messages.js";
import { order } from "../agents/units/orders.js";
import { BUDGET, humansCounts, humansHistory, monthBudget, outsidePath, replyMails } from "../agents/units/outside.js";
import { comments, postNumbers } from "../agents/company/comments.js";
import { posts as allPosts } from "../agents/units/posts.js";
import { quota, resetText } from "../agents/units/quota.js";
import { home, settings as unitSettingsOf, unitNow, unitSettings, unitState, type Unit } from "../agents/units/settings.js";
import { updateView } from "../update.js";
import { nightRest } from "../scheduler/rules.js";
import { lastBeat, livenessSettings } from "../oversight/liveness.js";
import { openFounderTasks, readerOf } from "../agents/company/founder-tasks.js";
import { hqHandoffs } from "../agents/company/handoff.js";
import { channelEffort } from "../agents/company/channels.js";
import { configHistory } from "../agents/company/history.js";
import { knowledge } from "../agents/company/knowledge.js";
import { forSale, projectStatuses } from "../agents/company/products.js";
import { ordersByProject, projectGoals } from "../agents/company/project-goals.js";
import { layoutOf, repoOf } from "../agents/company/project-folder.js";
import { cockpitHealth } from "../agents/company/cockpit.js";
import { blocksSince, companyStart, founderNeeded } from "../agents/company/scoreboard.js";
import { allSales as sales } from "../agents/company/gumroad.js";
import { allRequests } from "../agents/company/requests.js";
import { fallbackView, noneSignedIn } from "../agents/company/fallback.js";
import { allRoutines } from "../agents/company/routines.js";
import { activity } from "../agents/company/activity.js";
import { projectFolders } from "./intake.js";
import { nextBlock } from "./flow.js";
import { brief, dayTime, firstSentence, jsonlTail, leadSentence, LINK, long, short } from "./text.js";

/** What HQ shows: read only, from the same files the agents and the bot use. */

export const hqFiles = {
  /** The company's own images of its people and office; without them the page shows initials. */
  get images(): string {
    return images ?? join(paths.config, "images");
  },
  set images(v: string) {
    images = v;
  },
};
let images: string | undefined;

export const IMAGE = /^[a-z]+(-full|-day|-night)?\.jpg$/;
const DOCUMENTS: [string, string, string][] = [["strategie", "Strategy", "STRATEGY.md"], ["handbuch", "Handbook", "HANDBOOK.md"],
  ["lektionen", "Lessons", "LESSONS.md"], ["founder", "About you", "FOUNDER.md"]];
const FILE_ENDINGS = [".md", ".txt", ".csv"];
const FILE_BYTES = 300_000;
const NEXT_COUNT = 5;
const OPEN_STATES = ["open"];
const WAITING_FOR = ["waiting for "];
export const BOARD_PASSED = ["Proposal from the board, please look at it: "];
export const BOARD_READ = ["Board report of %s read."];
/** A message to an agent as the founder reads it: the shell writes to agents in English, HQ shows it in the founder's
 * language before it is shortened, since a cut sentence no longer matches its translation. */
const heard = (text: string): string => founderWords.say(text);

const SECTION = /^(Situation|Why it is not working|Proposals|Since the last report):\s*$/m;

const real = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);

function fileRoots(): Record<string, string> {
  // projects the founder brought in may live outside the company's projects folder
  const registered = Object.fromEntries(Object.values(readJson<Record<string, string>>(companyProjects.registry(), {}))
    .map((f, i) => [`project${i}`, f]));
  return { ceo: config().memory, units: folder("units"), projects: companyProjects.root(), knowledge: knowledge.folder(), ...registered };
}

/**
 * A company file to read in HQ: an absolute path or a short path like units/finance/X.md. Only text from the
 * folders of the CEO, the units and the projects, no hidden files; keys are masked.
 */
export function readFile(ref: unknown): { name: string; text: string } | null {
  const r = String(ref ?? "").trim();
  const roots = fileRoots();
  const m = /^(ceo|units|projects|knowledge|bereiche|projekte)\/(.+)$/.exec(r);
  let candidate: string | null = null;
  // short paths may still name the folders as older installations called them
  if (m) candidate = join(roots[{ bereiche: "units", projekte: "projects" }[m[1]] ?? m[1]], m[2]);
  else if (r.startsWith("/")) candidate = r;
  if (!candidate || !FILE_ENDINGS.includes(extname(candidate).toLowerCase()) || candidate.split(sep).some((t) => t.startsWith("."))) return null;
  const resolved = real(candidate);
  if (!resolved) return null;
  const rootReals = Object.values(roots).map(real).filter(Boolean) as string[];
  if (!rootReals.some((w) => inside(resolved, w)) || !statSync(resolved).isFile() || statSync(resolved).size > FILE_BYTES) return null;
  return { name: basename(resolved), text: long(readFileSync(resolved, "utf8"), FILE_BYTES) };
}

export interface ForYou {
  title: string;
  short: string;
  since: string;
  parts: [string, string][];
  /** A prepared task of an agent (founder-tasks.ts): its id and who asked; the answer goes to that agent. */
  task?: string;
  from?: string;
  /** Who reads the answer when it is not the one who asked: that unit is switched off. */
  to?: string;
  /** An action waiting for the founder's approval (freedom.ts): its number, what kind it is and a post's image. */
  approval?: string;
  action?: string;
  image?: string | null;
  video?: string | null;
  /** The mail an approval is about, exactly as it goes out (the signature comes below), with its attachments' names. */
  mail?: { to: string; subject: string; text: string; files: string[] };
  /** An approval's own key (draftKey): a device keeps what the founder writes about it under this, not under its number. */
  draft?: string;
  /** Which request or recipient a draft belongs to, even when titles match. */
  answerKey?: string;
  /** What this request or task asks, as a key (versionOf): an answer counts only for what the founder read. */
  version?: string;
  /** A request to development that nobody else reads: this installation has no maintenance round. */
  development?: boolean;
  /** A step in the company's browser (hq/browser.ts): the request's id and the page to start at. */
  browser?: string;
  page?: string;
}

/** What waits for the founder: from REQUESTS.md, then the agents' prepared tasks. */
export const forYou = (): ForYou[] => [...approvalItems(), ...browserItems(), ...openRequests().map((r) => r.item), ...taskItems()];

const versionOf = (...parts: unknown[]): string =>
  createHash("sha256").update(paths.state).update("\0").update(JSON.stringify(parts).replace(/ +/g, " ")).digest("base64url");

/**
 * What waits for the founder in REQUESTS.md, each with the number of its section: open requests to them (Who: founder or their name, Status: open) and
 * every request whose status says "waiting for <founder>", also those to development; without a maintenance round also
 * the open ones to development, to pass on.
 */
export function openRequests(blocks?: string[]): { nr: number; item: ForYou }[] {
  const path = join(config().memory, "REQUESTS.md");
  if (!blocks && !existsSync(path)) return [];
  const founder = (config().founder ?? "").toLowerCase();
  const out: { nr: number; item: ForYou }[] = [];
  blocks ??= readFileSync(path, "utf8").split("\n## ");
  // Include the full heading and source, not just the visible date or the shortened text.
  // Only exact copies need an occurrence number. Closed copies still occupy their places.
  const stems = blocks.map((block) => block.replace(/^- Status: .*$/m, "").trim().replace(/ +/g, " "));
  const totals = new Map<string, number>(), seen = new Map<string, number>();
  for (const stem of stems.slice(1)) totals.set(stem, (totals.get(stem) ?? 0) + 1);
  for (const [nr, block] of blocks.entries()) {
    if (!nr) continue; // what stands above the first request
    const stem = stems[nr], nth = (seen.get(stem) ?? 0) + 1;
    seen.set(stem, nth);
    const [head, ...rest] = block.split("\n");
    const fields: Record<string, string> = {};
    for (const m of rest.join("\n").matchAll(/^- (\w+(?: for)?): (.*)$/gm)) fields[m[1]] = m[2].trim();
    const status = (fields.Status ?? "").toLowerCase();
    const toFounder = ["founder", founder].includes((fields.Who ?? "").toLowerCase()) && OPEN_STATES.some((s) => status.startsWith(s));
    const development = !SERVICES.maintenance.wanted!() && (fields.Who ?? "").toLowerCase() === "development" && OPEN_STATES.some((s) => status.startsWith(s));
    if (development || toFounder || WAITING_FOR.some((w) => ["founder", founder].some((n) => n && status.startsWith(w + n)))) {
      const date = /\((\d\d\.\d\d\.)\d{4}/.exec(head);
      const item: ForYou = { title: head.replace(/\s*\(.*\)\s*$/, "").trim(), short: firstSentence(fields["What for"] ?? ""), since: date ? date[1] : "",
        ...(development ? { development } : {}),
        // development's steps are not the founder's
        parts: ["What for", "Cost", "Steps", "Status"].filter((k) => fields[k])
          .map((k) => [development && k === "Steps" ? "What should change" : k, long(fields[k], 4000)]) };
      const copies = totals.get(stem)!;
      const answerKey = versionOf(stem, nth, copies, copies > 1 ? fields.Status : "");
      out.push({ nr, item: { ...item, answerKey, version: versionOf(answerKey, fields.Status) } });
    }
  }
  return out;
}

/** Who asks: the CEO by the name HQ gives it (an AI employee's), everyone else by the label they asked with. */
const from = (x: { who: string; label: string }): string => (x.who === "ceo" ? ceoName() : x.label);

/**
 * Tells an approval apart from every other one, also from the same number in another company on this address. The same
 * from the question to the end, also after HQ started again: a changed text that was on its way is then only on the
 * founder's device. Nothing of the company or the mail can be read from it, and it is kept nowhere.
 */
export const draftKey = (a: Approval): string =>
  createHash("sha256").update(JSON.stringify([paths.state, a.id, a.time, a.summary])).digest("base64url");

/** Actions that wait for the founder's approval (freedom "ask"), oldest first. */
function approvalItems(): ForYou[] {
  return openApprovals().map((a) => ({ ...a, draft: draftKey(a), held: /\s\(held: (.+)\)$/s.exec(a.summary)?.[1] ?? null }))
    .map((a) => ({ ...a, summary: a.held ? a.summary.replace(/\s\(held: .+\)$/s, "") : a.summary })).map((a) => ({
    // a post shows its whole text: the founder approves exactly what goes out
    title: `${a.label}: ${ACTION_NAMES[a.kind]}`, short: (a.kind === "post" && allPosts()[String(a.payload)]?.text) || a.summary, since: `${a.time.slice(8, 10)}.${a.time.slice(5, 7)}.`, approval: a.id, draft: a.draft, from: from(a),
    action: ACTION_NAMES[a.kind], image: a.kind === "post" && postImage(String(a.payload)) ? `/postimage/${String(a.payload)}` : null,
    video: a.kind === "post" && postVideo(String(a.payload)) ? `/postvideo/${String(a.payload)}` : null,
    ...(mailOf(a) ? { mail: mailShown(a.payload) } : {}),
    parts: [["What", mailOf(a) ? mailText(a.payload) : a.summary], ...(a.held ? [["Why", `Held: ${a.held}`]] : []), ...answered(mailOf(a)?.in_reply_to),
      ["From", from(a)]] as [string, string][],
  }));
}

/** What became of a mail the founder decided about. "unsure": the provider did not confirm it or HQ ended on the way, so it may have gone out all the same. */
export interface DecidedMail {
  id: string;
  /** The same key as while it waited (ForYou.draft). */
  draft: string;
  to: string;
  subject: string;
  /** The text it went out with, or would have; null while the founder's changed text is on its way or nobody heard how that ended: only that it was changed is kept then. */
  text: string | null;
  from: string;
  t: string;
  state: "sending" | "sent" | "failed" | "unsure" | "refused";
  /** What stopped it, in the shell's words; never the provider's. */
  why: string | null;
}

/** The mails the founder decided about in the last day, newest first: every one that is on its way or did not go out, and the last five others. */
export function decidedMails(): DecidedMail[] {
  const day = addDays(unitNow(), -1).getTime();
  const all = Object.values(approvals()).flatMap((a): (DecidedMail & { time: number })[] => {
    const m = mailOf(a);
    const at = a.status === "begun" ? a.sending!.since : a.decided; // none while it is open
    if (!m || !at || parseIso(at).getTime() < day) return [];
    const result = (a.result ?? "").replace(/^Allowed, but it did not work: /, "");
    const failed = /^Mail (?:reply )?to \S+ failed/.test(result);
    // only a refusal by the provider says for sure that an attempt sent nothing (outreach.ceoMail), not an error on its side
    const tried = failed && !/Resend 4\d\d/.test(result);
    const state = underWay(a) ? "sending" : a.status === "allowed" ? "sent" : a.status === "refused" ? "refused" : a.status !== "failed" || tried ? "unsure" : "failed";
    return [{ id: a.id, draft: draftKey(a), to: m.to, subject: m.subject, text: a.sending?.changed ? null : m.text, from: from(a), t: dayTime(at), state, time: parseIso(at).getTime(),
      why: state !== "failed" ? null : failed ? "the provider did not accept it." : result.replace(/^Mail (?:reply )?to \S+ not sent: /, "") }];
  }).sort((x, y) => y.time - x.time || Number(y.id) - Number(x.id));
  const quiet = all.filter((m) => m.state === "sent" || m.state === "refused").slice(5);
  return all.filter((m) => !quiet.includes(m)).map(({ time: _, ...m }) => m);
}

const mailShown = (m: unknown): ForYou["mail"] => {
  const x = (m ?? {}) as { to?: string; subject?: string; text?: string; attachments?: string[] };
  return { to: x.to ?? "?", subject: x.subject ?? "", text: x.text ?? "", files: (x.attachments ?? []).map((p) => basename(p)) };
};

/** The mail a reply answers, so the founder can judge the reply. */
function answered(id?: string | null): [string, string][] {
  const m = id ? inbox.mail(id) : null;
  return m && typeof m.text === "string" ? [["Their mail", `${String(m.from ?? "")}\n\n${m.text.trim().slice(0, 6000)}`]] : [];
}

/** An attachment of a mail that waits for approval, read the way it would be sent: [name, content] or null. */
export function approvalFile(id: string, n: number): [string, Buffer] | null {
  const a = openApprovals().find((x) => x.id === id);
  const m = a ? mailOf(a) : null;
  const path = m?.in_reply_to ? m.attachments?.[n] : undefined;
  return path ? outreach.checkAttachments(m!.in_reply_to!, [path])[1]?.[0] ?? null : null;
}

/** Steps that wait for the founder in the company's browser. */
const browserItems = (): ForYou[] => hqHandoffs().map((h) => ({ title: h.reason, short: "", since: `${h.time.slice(8, 10)}.${h.time.slice(5, 7)}.`,
  from: from(h), browser: h.id, page: h.url, parts: [["From", from(h)]] }));

const mailText = (m: unknown): string => {
  const x = (m ?? {}) as { to?: string; subject?: string; text?: string };
  return `To: ${x.to ?? "?"}\nSubject: ${x.subject ?? ""}\n\n${x.text ?? ""}`;
};

/** The agents' prepared tasks for the founder, oldest first. */
export function taskItems(): ForYou[] {
  return openFounderTasks().map((t): ForYou => {
    const reader = readerOf(t);
    const answerKey = versionOf(t.id, t.who, t.label, reader, t.product ?? "company", t.time);
    return {
      title: t.title, short: firstSentence(t.why), since: `${t.time.slice(8, 10)}.${t.time.slice(5, 7)}.`, task: t.id, from: from(t), ...(reader === t.who ? {} : { to: ceoName() }),
      answerKey, version: versionOf(answerKey, t.title, t.why, t.link, t.steps, t.prepared, t.done_when),
      parts: ([["From", from(t) + (t.asks > 1 ? ` (asked ${t.asks} times)` : "")], ["Why", t.why], ["Link", t.link],
        ["Steps", t.steps.map((x, i) => `${i + 1}. ${x}`).join("\n")], ["Prepared", t.prepared.join("\n")], ["Done when", t.done_when]] as [string, string][])
        .filter(([, v]) => v),
    };
  });
}

/** What the founder last wrote to the CEO, open or already read (only the texts). */
function writtenToCeo(): string[] {
  return [ceoFiles.founderInbox, ceoFiles.founderArchive].flatMap((p) => jsonlTail<{ text?: string }>(p, 400).map((m) => String(m.text ?? "")));
}

/**
 * The board's last report. It stays with the founder until they have passed every proposal to the CEO or marked the
 * report as read; both go to the CEO as a message and are read back from there.
 */
export function board(): Record<string, unknown> | null {
  const dir = join(paths.logs, "board");
  const reports = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".md")).sort() : [];
  if (!reports.length) return null;
  const text = readFileSync(join(dir, reports.at(-1)!), "utf8");
  const parts = text.split(SECTION);
  const section: Record<string, string> = {};
  for (let i = 1; i < parts.length - 1; i += 2) section[parts[i]] = parts[i + 1].trim();
  // each proposal whole, what and why, so the founder can read it before passing it on
  const proposals = [...(section.Proposals ?? "").matchAll(/^\d+\.\s*What:\s*(.+?)(?:\s+Why:\s*(.+?))?\s*$/gm)]
    .map((m) => ({ what: m[1].trim(), why: (m[2] ?? "").trim() })).slice(0, 3);
  const day = reports.at(-1)!.replace(/\.md$/, "");
  const date = /^\d{4}-\d\d-\d\d$/.test(day) ? day.split("-").reverse().join(".") : day;
  const written = new Set(writtenToCeo());
  // a proposal passed on before HQ showed them whole went with its first 90 characters
  const passed = (v: string) => BOARD_PASSED.some((w) => written.has(w + v) || written.has(w + short(v, 90)));
  const goOn = proposals.map((v) => ({ text: v.what, why: v.why, continue: passed(v.what) }));
  const read = [...written].some((t) => BOARD_READ.some((g) => t.startsWith(g.replace("%s", date))));
  return { day, date, sentence: firstSentence(section["Why it is not working"] || section.Situation), proposals: goOn,
    open: !read && !(goOn.length && goOn.every((v) => v.continue)), text: short(text, 6000) };
}

export function deadlines(): Record<string, unknown>[] {
  return (config().deadlines ?? []).map((t, i) => {
    const until = parseIso(t.until);
    const days = Math.round((until.getTime() - parseIso(today()).getTime()) / 86_400_000);
    // the metric in backticks is for the CEO; HQ shows (and translates) the words before it
    return { i, what: t.what.replace(/ \(`.*$/, ""), until: strftime(until, "%d.%m."), iso: t.until, days };
  });
}

/** The CEO's plan for a product: how many of its steps are done and which one is up now, or null. */
function ceoPlan(name: string): { done: number; total: number; up_now: string | null } | null {
  const p = readJson<Record<string, { milestones?: { status?: string; what: string }[] }>>(join(paths.state, "ceo_plan.json"), {})[name];
  const ms = p && typeof p === "object" ? p.milestones : null;
  if (!ms?.length) return null;
  const next = ms.find((m) => ["running", "open"].includes(m.status ?? ""));
  return { done: ms.filter((m) => m.status === "done").length, total: ms.filter((m) => m.status !== "dropped").length,
    up_now: next ? short(next.what, 90) : null };
}

/** HQ's words that come with AVS, per language as founders name it in ceo.json (language). */
const SHIPPED: [RegExp, string, Record<string, string>][] = [[/^(de|deu|ger|german|deutsch)\b/i, "de-DE", de]];

/**
 * HQ's words in the founder's language: those AVS ships for it (ceo.json, language), with
 * config/zentrale-texts.json ({locale, texts: {English: own}}) changing or adding words. Otherwise HQ stays English.
 */
export function zentraleTexts(): { locale?: string; texts?: Record<string, string> } | null {
  const own = readJson<{ locale?: string; texts?: Record<string, string> } | null>(join(paths.config, "zentrale-texts.json"), null);
  let language = "";
  try {
    const c = config();
    language = String(c.zentrale_language ?? c.language ?? "").trim();
  } catch {
    // without a readable ceo.json only the installation's own words count
  }
  const shipped = shippedTexts(language);
  if (!shipped) return own;
  return { locale: own?.locale ?? shipped.locale, texts: { ...shipped.texts, ...(own?.texts ?? {}) } };
}

/** The languages HQ and the setup can be shown in: English and every language whose words come with AVS. */
export const ZENTRALE_LANGUAGES = ["English", "Deutsch"];

/** What HQ calls the CEO: an AI employee by its name, otherwise "CEO". */
export const ceoName = (): string => config().person || "CEO";
const ceoTitle = (): string => (config().person ? "Your AI employee" : "Leads the company");

/** The words AVS ships for a language as founders name it ("Deutsch", "German"), or null when it stays English. */
export function shippedTexts(language: string): { locale: string; texts: Record<string, string> } | null {
  if (/^en(glish)?\b/i.test(language.trim())) return null;
  const hit = SHIPPED.find(([re]) => re.test(language.trim()));
  return hit ? { locale: hit[1], texts: hit[2] } : null;
}

/** An amount in cents as the founder reads it: "19 €", "28.50 €", "35 USD". */
function cents(amount: number, currency: string): string {
  const n = Number.isInteger(amount / 100) ? String(amount / 100) : (amount / 100).toFixed(2);
  return currency.toLowerCase() === "eur" ? `${n} €` : `${n} ${currency.toUpperCase()}`;
}

const monthSales = () => Object.values(sales()).filter((s) => s.time.startsWith(today().slice(0, 7)));

/** Paid turnover of this month, per currency: "0 €" without a sale. */
export function monthTurnover(): string {
  const sum: Record<string, number> = {};
  for (const s of monthSales()) sum[s.currency] = (sum[s.currency] ?? 0) + s.amount;
  return Object.entries(sum).map(([c, a]) => cents(a, c)).join(" + ") || "0 €";
}

/** This month's sales through Stripe, newest first, with whether the buyer got the product. */
export function salesView(n = 12): Record<string, unknown> {
  const all = monthSales().sort((a, b) => b.time.localeCompare(a.time));
  return { turnover: monthTurnover(), count: all.length, items: all.slice(0, n).map((s) => ({ t: dayTime(s.time), product: short(s.product, 80),
    amount: cents(s.amount, s.currency), delivery: s.delivery_problem ? "delivery failed" : s.delivered ? "delivered" : s.product_folder ? "not delivered yet" : "" })) };
}

/** The image of a person is named like them (alex.jpg); whoever has none gets their initials. */
/** The pictures of the team gallery that come with HQ (ui/public/assets/team, served from the build), by name. */
export function pictures(): string[] {
  const dir = join(paths.code, "ui", "public", "assets", "team");
  return existsSync(dir) ? readdirSync(dir).filter((f) => /^[a-z-]+\.jpg$/.test(f)).map((f) => f.slice(0, -4)).sort() : [];
}

/** A person's picture: the one picked from the gallery ("team/fox"), else the company's own image of the name, else none. */
export function pictureOf(name: string | undefined, picture: unknown): string | null {
  return typeof picture === "string" && pictures().includes(picture) ? `team/${picture}` : imageOf(name);
}

export function imageOf(name: string | undefined): string | null {
  const n = (name ?? "").toLowerCase();
  return IMAGE.test(n + ".jpg") && existsSync(join(hqFiles.images, n + ".jpg")) ? n : null;
}

/** The state of the build plan if the unit is building a product right now, otherwise null. */
function build(name: string, v: Unit): Record<string, unknown> | null {
  if (!(v.work_folder && order(name).buildplan)) return null;
  const s = planState(v.work_folder);
  return { project: basename(v.work_folder), exists: s.exists, done: s.done, stories: s.stories, milestones: s.milestones.length,
    reviewed: s.milestones.filter((m) => m.reviewed).length, finished: s.finished, to_review: s.to_review,
    file: s.exists ? join(v.work_folder, "docs", "STORIES.md") : null };
}

export function team(): Record<string, unknown>[] {
  const [, bs] = unitSettingsOf();
  const st = ceoState();
  // since when someone works: the start of the running block, for HQ's line "Ben is working since 08:23"
  const people: Record<string, unknown>[] = [{ id: "ceo", name: ceoName(), title: ceoTitle(), image: pictureOf("ceo", config().picture), active: true,
    working: Boolean(st.block), since: st.block?.start ?? null, last_result: null }];
  for (const [name, v] of Object.entries(bs)) {
    const res = jsonlTail<{ what: string }>(join(home(), name + "_results.jsonl"), 1);
    const block = unitState(name).block;
    people.push({ id: name, name: v.person || v.title, title: v.title, image: pictureOf(v.person, v.picture), active: Boolean(v.active),
      working: Boolean(block), since: block?.start ?? null, last_result: res.length ? brief(res.at(-1)!.what, 80) : null, build: build(name, v) });
  }
  return people;
}

export interface PublicMember {
  id: string;
  name: string;
  role: string;
  working: boolean;
  since: string | null;
  /** Why the running block started, as a category only: a mail, the founder, an order of the CEO, a colleague, or own work. */
  cause: "mail" | "founder" | "ceo" | "colleague" | "own" | null;
  /** The team member the work came from (an id of this list), if there is one. */
  from: string | null;
}

/** The occasions of a block that came from somewhere; every other occasion is the agent's own work. */
const CAUSES: Record<string, PublicMember["cause"]> = { mail: "mail", founder: "founder", order: "ceo", message: "colleague", on_call: "colleague" };

/** Why a running block started and from whom, without any text of it. */
function causeOf(b: { occasion?: string; messages?: { source: string }[] } | null | undefined, team: string[]): Pick<PublicMember, "cause" | "from"> {
  if (!b) return { cause: null, from: null };
  const cause = CAUSES[b.occasion ?? ""] ?? "own";
  const source = b.messages?.[0]?.source ?? "";
  const from = cause === "ceo" ? "ceo" : cause === "colleague" && team.includes(source) ? source : null;
  return { cause, from };
}

/**
 * The team as the public website may show it, live: name, role, whether and since when (ISO time with offset)
 * someone works, and why as a category (cause, from). No free text,
 * no orders, no results: this is the only part of HQ outside the founder's access.
 */
export function publicTeam(): { team: PublicMember[]; paused: boolean } {
  const [, bs] = unitSettingsOf();
  const since = (b?: { start?: string } | null) => b?.start ?? null;
  const st = ceoState();
  const ids = ["ceo", ...Object.entries(bs).filter(([, v]) => v.active).map(([n]) => n)];
  const team: PublicMember[] = [{ id: "ceo", name: ceoName(), role: ceoTitle(), working: Boolean(st.block), since: since(st.block), ...causeOf(st.block, ids) }];
  for (const [name, v] of Object.entries(bs)) {
    if (!v.active) continue;
    const b = unitState(name).block;
    team.push({ id: name, name: v.person || v.title || name, role: v.title || name, working: Boolean(b), since: since(b), ...causeOf(b, ids) });
  }
  // the founder paused the company: the website can show it resting instead of an empty office
  return { team, paused: existsSync(join(paths.state, "PAUSE")) };
}

export interface PublicNumbers {
  since: string | null;
  days: number;
  revenue: string;
  sales: number;
  reached: number;
  replies: number;
  posts: number;
  for_sale: number;
  blocks: number;
  founder_needed: number;
  per_day: { day: string; reached: number; replies: number }[];
  time: string;
}

/** Days of the public numbers' small chart. */
const NUMBER_DAYS = 14;
let numbersCache: { at: number; value: PublicNumbers } | null = null;

/**
 * The company in numbers as the public website may show them, live: only counts and sums since it started, nothing
 * about a person, a customer or an order. Read at most every ten minutes.
 */
export function publicNumbers(): PublicNumbers {
  if (numbersCache && Date.now() - numbersCache.at < 600_000) return numbersCache.value;
  const since = companyStart();
  const start = since ? parseIso(since) : unitNow();
  // calendar days, the first one counted: started yesterday is day 2
  const daysUntil = (end: Date) => Math.max(1, Math.round((parseIso(localDate(end)).getTime() - parseIso(localDate(start)).getTime()) / 86_400_000) + 1);
  const history = humansHistory(daysUntil(unitNow()));
  // a paused company stops counting its days on the day it was paused; its counts still cover every day
  const pause = join(paths.state, "PAUSE");
  const days = existsSync(pause) ? Math.min(daysUntil(unitNow()), daysUntil(statSync(pause).mtime)) : daysUntil(unitNow());
  const total = (k: string) => Object.values(history).reduce((s, d) => s + (d[k] ?? 0), 0);
  const sum: Record<string, number> = {};
  const all = Object.values(sales());
  for (const s of all) sum[s.currency] = (sum[s.currency] ?? 0) + s.amount;
  const needed = founderNeeded(since ?? "");
  const value: PublicNumbers = {
    since, days, revenue: Object.entries(sum).map(([c, a]) => cents(a, c)).join(" + ") || "0 €", sales: all.length,
    reached: total("person"), replies: total("reply"), posts: total("public"), for_sale: Object.keys(forSale()).length,
    blocks: blocksSince(strftime(start, "%Y%m%d")), founder_needed: needed,
    per_day: Object.entries(history).slice(-NUMBER_DAYS).map(([day, d]) => ({ day, reached: d.person ?? 0, replies: d.reply ?? 0 })),
    time: isoLocal(unitNow(), "minutes"),
  };
  numbersCache = { at: Date.now(), value };
  return value;
}

/** Forgets the cached public numbers (tests). */
export function forgetPublicNumbers(): void {
  numbersCache = null;
}

/** The name for a sender id in the company channel: person, CEO or shell. */
function who(ident: string): string {
  if (ident === "shell") return heard("Shell");
  if (ident === "ceo") return ceoName();
  if (ident === "founder") return config().founder || "Founder";
  const v = unitSettingsOf()[1][ident];
  return v?.person || v?.title || ident;
}

/** What the agent last said in its own words in the running block (interim state), without the final answer. */
function lastSaid(runDir: string): string | null {
  const texts = jsonlTail<{ type?: string; item?: { type?: string; text?: string } }>(join(runDir, "events.jsonl"))
    .filter((e) => e.type === "item.completed" && e.item?.type === "agent_message" && !String(e.item.text ?? "").trimStart().startsWith("{"))
    .map((e) => e.item!.text as string);
  return texts.length ? brief(texts.at(-1), 160) : null;
}

/** One sentence on what the person is doing or waiting for. Only reads, starts nothing. */
function nowDoing(name: string, v: Unit, st: ReturnType<typeof unitState>, job: ReturnType<typeof order>, b: PlanState | null): [string, string] {
  if (!v.active) return ["off", "switched off"];
  if (existsSync(join(paths.state, "PAUSE"))) return ["off", "paused"];
  if (st.block) {
    const what = lastSaid(join(paths.logs, name, st.block.id));
    return ["go", `working since ${st.block.start.slice(11, 16)}${what ? ": " + what : ""}`];
  }
  const c = config();
  if (nightRest(c, unitNow(), ceoState())) return ["wait", `night rest until ${c.night_rest_until ?? 7}:00`];
  if (st.folder_gone) return ["wait", "waiting: the folder of its project is gone"];
  if (job.new) return ["go", "starts the new order shortly"];
  const post = readInbox(name);
  if (st.continue) return ["go", "continues shortly"];
  if (post.length) {
    // a message without wake waits until the oldest is quietMinutes old (see u_message); say when, not "shortly"
    const from = who(post.at(-1)!.source);
    const at = isoLocal(new Date(parseIso(post[0].time).getTime() + unitSettings.quietMinutes * 60_000));
    if (post.some((m) => m.wake) || parseIso(at) <= unitNow()) return ["go", `reads a message from ${from} shortly`];
    return ["wait", `reads a message from ${from} at ${at.slice(11, 16)}`];
  }
  if (b && b.exists && !b.open && b.to_review.length) return ["wait", `waiting for ${who(REVIEWER)} to review ${b.to_review[0]}`];
  if (b && b.exists && !b.open && b.acceptance_due) return ["wait", `waiting for ${who(PLANNER)} to accept the product`];
  if (st.order_open && st.order_due) return ["wait", `next wake-up call ${dayTime(st.order_due)}`];
  if (st.order_open) {
    // a unit that waits for a colleague's answer to its request waits for that colleague, not for the CEO
    const asked = Object.values(allRequests()).find((r) => r.status === "open" && r.from === name
      && r.time.slice(0, 16) >= (st.order_since ?? "").slice(0, 16));
    return ["wait", asked ? `waiting for an answer from ${who(asked.to)}` : "waiting for an answer from the CEO"];
  }
  if (st.asleep) return ["wait", "sleeps until something new comes"];
  if (v.wake === "regular" && st.next_due) return ["wait", `next wake-up call ${dayTime(st.next_due)}`];
  return ["wait", "waiting for an order"];
}

/** What is up for the person: open stories, reviews, waiting messages, due entries, weekly goal. */
interface NextItem {
  kind: "story" | "review" | "message" | "due" | "goal";
  label: string;
  text: string;
  detail?: string;
}

function upNext(name: string, v: Unit, b: PlanState | null): { points: string[]; more: number; items: NextItem[] } {
  const points: string[] = [];
  const items: NextItem[] = [];
  if (b?.exists) {
    for (const t of stories(b, "doing")) {
      points.push("In progress: " + t);
      items.push({ kind: "story", label: "Story in progress", text: t });
    }
    for (const t of stories(b, "todo")) {
      points.push(t);
      items.push({ kind: "story", label: "Story", text: t });
    }
  }
  if (name === REVIEWER) {
    for (const [n, w] of Object.entries(unitSettingsOf()[1])) {
      if (w.active && w.work_folder && order(n).buildplan) {
        for (const m of planState(w.work_folder).to_review) {
          points.push(`Review ${m} of ${basename(w.work_folder)}`);
          items.push({ kind: "review", label: "Review", text: `${m} of ${basename(w.work_folder)}` });
        }
      }
    }
  }
  for (const m of readInbox(name)) {
    points.push(`Message from ${who(m.source)}: ${brief(heard(m.text), 90)}`);
    items.push({ kind: "message", label: "From " + who(m.source), text: long(heard(m.text).replace(LINK, "(link)")) });
  }
  if (v.pipeline) {
    for (const e of dueEntries(pipeline(), today())) {
      points.push(`${e.name}: ${e.next_step || "due"}`);
      items.push({ kind: "due", label: "Due today", text: `${e.name}: ${e.next_step || "due"}` });
    }
  }
  if (v.self_directed) {
    const w = weeklyGoal(name);
    if (w.goal) {
      points.push("Weekly goal: " + brief(w.goal, 120));
      items.push({ kind: "goal", label: w.by === "founder" ? "Weekly goal · by you" : "Weekly goal", text: long(w.goal),
        detail: w.measured_by ? "Measured by: " + long(w.measured_by) : undefined });
    }
  }
  return { points: points.slice(0, NEXT_COUNT).map((p) => short(p, 140)), more: Math.max(0, points.length - NEXT_COUNT), items: items.slice(0, 12) };
}

/** What the person delivered today with evidence, newest first. */
function deliveredToday(name: string): { t: string; what: string; evidence: string }[] {
  return jsonlTail<{ time: string; what: string; evidence?: string }>(join(home(), name + "_results.jsonl"), 20)
    .filter((e) => e.time.startsWith(today())).reverse().slice(0, 6)
    .map((e) => ({ t: e.time.slice(11, 16), what: long(e.what), evidence: long(String(e.evidence ?? "").replace(LINK, "(link)")) }));
}

/** What the CEO reported as done today without a question to the founder (its "CEO: …" notices), newest first. */
function ceoDeliveredToday(): { t: string; what: string; evidence: string }[] {
  return jsonlTail<{ time: string; kind: string; text: string }>(updatesFile(), 50)
    .filter((u) => u.time.startsWith(today()) && u.text.startsWith("CEO: ")).reverse().slice(0, 6)
    .map((u) => ({ t: u.time.slice(11, 16), what: leadSentence(u.text.slice(5).replace(LINK, "(link)")), evidence: "" }));
}

/** For every person: current order, what they are doing, what is up next. */
export function tasks(): Record<string, unknown>[] {
  const [c, bs] = unitSettingsOf();
  const st = ceoState();
  let kind: string;
  let sentence: string;
  if (existsSync(join(paths.state, "PAUSE"))) [kind, sentence] = ["off", "paused"];
  else if (st.block) {
    const what = lastSaid(join(paths.logs, "ceo", st.block.id));
    [kind, sentence] = ["go", `working since ${st.block.start.slice(11, 16)}${what ? ": " + what : ""}`];
  } else if (c.ceo_on_call) [kind, sentence] = ["wait", "on call only: when you write or someone is stuck"];
  else [kind, sentence] = ["wait", st.next_due ? `next wake-up call ${dayTime(st.next_due)}` : "waiting"];
  const arrival = readInbox("ceo");
  const people: Record<string, unknown>[] = [{ id: "ceo", name: ceoName(), title: ceoTitle(), image: pictureOf("ceo", config().picture), active: true, order: null,
    now: { kind, text: sentence }, next: { points: arrival.slice(-NEXT_COUNT).map((m) => `Message from ${who(m.source)}: ${brief(heard(m.text), 90)}`),
      more: Math.max(0, arrival.length - NEXT_COUNT),
      items: arrival.slice(-12).map((m) => ({ kind: "message", label: "From " + who(m.source), text: long(heard(m.text).replace(LINK, "(link)")) })) },
    delivered: ceoDeliveredToday() }];
  for (const [name, v] of Object.entries(bs)) {
    const job = order(name);
    const b = v.work_folder && job.buildplan ? planState(v.work_folder) : null;
    const [k, s] = nowDoing(name, v, unitState(name), job, b);
    const text = (job.text ?? "").split(/\n\nDone when:/);
    people.push({ id: name, name: v.person || v.title, title: v.title, image: pictureOf(v.person, v.picture), active: Boolean(v.active),
      order: job.text ? { text: long(text[0]), done_when: text.length > 1 ? long(text.slice(1).join("\n\nDone when:")) : null,
        since: job.since ? dayTime(job.since) : null, open: Boolean(unitState(name).order_open || job.new) } : null,
      now: { kind: k, text: s }, next: v.active ? upNext(name, v, b) : { points: [], more: 0, items: [] },
      delivered: v.active ? deliveredToday(name) : [] });
  }
  return people;
}

/**
 * The last messages in the company channel. The same message to several people in the same minute appears once;
 * addresses become "(link)".
 */
export function channelLines(n = 8, length = 140): Record<string, unknown>[] {
  const [, bs] = unitSettingsOf();
  const names: Record<string, string> = Object.fromEntries(Object.entries(bs).map(([k, v]) => [k, v.person || v.title || k]));
  let founder = "You";
  try {
    founder = config().founder ?? "You";
  } catch {
    // no configuration: the founder is "You"
  }
  Object.assign(names, { ceo: ceoName(), shell: heard("Shell"), founder });
  const out: { t: string; source: string; to: string; toAll: string[]; fromName: string; toName: string; text: string }[] = [];
  for (const m of channel().slice(-3 * n)) {
    const z = { t: m.time.slice(11, 16), source: m.source, to: m.to, toAll: [m.to], fromName: names[m.source] ?? m.source,
      toName: names[m.to] ?? m.to, text: long((m.source === "shell" ? heard(m.text) : m.text).replace(LINK, "(link)"), length) };
    const previous = out.at(-1);
    if (previous && previous.source === z.source && previous.t === z.t && previous.text === z.text) {
      if (!previous.toAll.includes(z.to)) {
        previous.toAll.push(z.to);
        previous.toName += ", " + z.toName;
      }
      continue;
    }
    out.push(z);
  }
  return out.slice(-n);
}

export const goalText = (): string => (existsSync(ceoFiles.goal) ? readFileSync(ceoFiles.goal, "utf8") : "");

/** Allows long names with a source in brackets. */
export const LIMIT_LINE = /^- ([^:\n]{2,80}):[ \t]*(.+)$/gm;
const LIMITS_HEAD = /\n## (?:Limits|Grenzen)\b/; // a GOAL.md in German names the section Grenzen
export { BUDGET };

/** Start and end of the section ## Limits (or ## Grenzen) in GOAL.md, or null. */
export function limitsSection(text: string): [number, number] | null {
  const m = LIMITS_HEAD.exec(text);
  if (!m) return null;
  const a = m.index;
  const e = text.indexOf("\n## ", a + 1);
  return [a, e < 0 ? text.length : e];
}

/** The limits from GOAL.md, per point keyword and first sentence; none of it is in the code. */
export function limits(): Record<string, string>[] {
  const text = goalText();
  const part = limitsSection(text);
  return [...(part ? text.slice(part[0], part[1]) : "").matchAll(LIMIT_LINE)].map((m) => ({ what: m[1].trim(), short: firstSentence(m[2]),
    text: long(m[2]), raw: m[2].trim() }));
}

/** The monthly budget from GOAL.md and what the units reported with an amount this month. */
export function budget(): Record<string, unknown> {
  const month = strftime(unitNow(), "%Y-%m");
  const items = jsonlTail<OutsideEntry>(outsidePath()).filter((e) => e.euro && e.time.startsWith(month));
  return { ...monthBudget(),
    items: [...items].reverse().map((e) => ({ t: dayTime(e.time), who: e.who, euro: e.euro, what: short(e.text.replace(/^Reported:\s*/, ""), 140) }))
      .slice(0, 12) };
}

/** Ideas from research, open ones first; the founder runs or discards them. */
export function ideasView(): Record<string, unknown>[] {
  const rank: Record<string, number> = { new: 0, waiting: 1, started: 2, dropped: 3 };
  return Object.entries(allIdeas()).sort(([, a], [, b]) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.time.localeCompare(b.time))
    .filter(([, i]) => i.status !== "dropped").slice(0, 12)
    .map(([k, i]) => ({ ...Object.fromEntries(["title", "idea", "who_pays", "why_now", "smallest_test", "expected_revenue", "risks", "evidence_links", "ceo_note"]
      .map((f) => [f, long((i as Record<string, unknown>)[f])])), id: k, status: i.status, t: dayTime(i.time),
    project: i.project ? (i.existing ? i.project : basename(i.project)) : null, existing: Boolean(i.existing),
    from: i.source === "founder" ? "you" : i.source === "ceo" ? "ceo" : "team" }));
}

/** Finance entries per month, running costs and the last entries. */
export function finance(): Record<string, unknown> {
  const all = bookings();
  const running: Record<string, (typeof all)[number]> = {};
  for (const e of all) if (e.kind === "expense" && e.recurring) running[e.what.toLowerCase()] = e; // the newest entry per item counts
  return { months: months(all), running_costs: Object.values(running).map((e) => ({ what: e.what, amount: e.amount, currency: e.currency,
    how: e.recurring })), last: all.slice(-10).reverse().map((e) => ({ date: e.date, kind: e.kind, amount: e.amount, currency: e.currency,
    what: short(e.what, 120) })) };
}

const QUOTE_START = /\n\s*(?:>|On .{0,120}wrote:|Am .{0,120}schrieb|-{3,}\s*Original|From:\s|Von:\s|_{8,})/i;

/** The replies to our mails, with text to expand; which ones count is decided like everywhere else. */
export function replies(days = 14, n = 8): Record<string, unknown>[] {
  return replyMails(days).slice(0, n).map(([head, address, arrival]) => {
    const m = inbox.mail(head.id ?? "") ?? head;
    const source = String(head.from ?? "");
    const text = m.confidential === true ? null : String(m.text ?? "").split(QUOTE_START)[0];
    return { id: m.id, source: short(source.replace(/\s*<.*>$/, "").replace(/^["' ]+|["' ]+$/g, "") || source, 60), address,
      subject: short(m.subject || "(no subject)", 120), t: dayTime(isoLocal(arrival)), text: text !== null ? long(text) : null };
  });
}

export function history(days = 7): Record<string, unknown>[] {
  return Object.entries(humansHistory(days)).map(([day, z]) => ({ day, reached: (z.person ?? 0) + (z.public ?? 0), replies: z.reply ?? 0,
    outside: z.outside ?? 0 }));
}

/** The path of the image for post nr, only from the posts' image folder. */
export const postImage = (nr: string): string | null => postMedia(nr, "image", [".png", ".jpg", ".jpeg"]);
/** The path of the video for post nr, from the same folder. */
export const postVideo = (nr: string): string | null => postMedia(nr, "video", [".mp4"]);

function postMedia(nr: string, kind: "image" | "video", endings: string[]): string | null {
  if (!/^\d{1,5}$/.test(nr)) return null;
  const stored = allPosts()[nr]?.[kind];
  if (!stored) return null;
  const path = real(stored);
  const folder = real(join(home(), "post_images"));
  return path && folder && path.startsWith(folder + sep) && !path.slice(folder.length + 1).includes(sep)
    && endings.includes(extname(path).toLowerCase()) ? path : null;
}

/** The newest comments on the company accounts and what became of them. */
export const commentsView = (n = 20): Record<string, unknown>[] => comments().slice(-n).reverse().map((c) => ({ nr: c.nr, platform: c.platform, author: c.author,
  text: c.text, t: dayTime(isoLocal(new Date(c.time))), link: c.link.startsWith("https://") ? c.link : null, status: c.status, answer: c.answer ?? null }));

export function postsView(n = 6, length = 280): Record<string, unknown>[] {
  const numbers = Object.fromEntries(postNumbers().map((p) => [p.link, p.numbers]));
  return Object.entries(allPosts()).sort(([, a], [, b]) => (b.time ?? "").localeCompare(a.time ?? "")).filter(([, p]) => p.status === "online")
    .slice(0, n).map(([nr, p]) => ({ nr, platform: p.platform, text: long(p.text, length), t: dayTime(p.time ?? ""), by: p.source ?? null,
      link: String(p.link ?? "").startsWith("https://") ? p.link : null, image: postImage(nr) ? `/postimage/${nr}` : null,
      numbers: numbers[p.link ?? ""] ?? null }));
}

/** Whether the agents' Chromium runs, as the service found at its start; nothing before the first check. */
function browserState(): { name: string; ok: boolean; text: string }[] {
  const s = readJson<{ ok?: boolean; text?: string }>(join(paths.state, "browser.json"), {});
  return typeof s.ok === "boolean" ? [{ name: "Browser of the agents", ok: s.ok, text: s.text ?? "" }] : [];
}

/** One point per service: is it running, and how did its last run end (read only). */
export const servicesView = {
  list(service = serviceControl.status("service"), beat = lastBeat()): Record<string, unknown>[] {
    return Object.entries(SERVICES).flatMap(([name, d]) => {
      const r = name === "service" ? service : serviceControl.status(name);
      if (!r.loaded && d.wanted && !d.wanted()) return []; // not needed here and not installed
      // the watch writes its log only when it had to act; its memory file shows every round
      const log = name === "watch" ? join(paths.state, "liveness.json") : join(paths.logs, d.log);
      const last = existsSync(log) ? isoLocal(statSync(log).mtime) : null;
      let ok: boolean;
      let text: string;
      if (!r.loaded) [ok, text] = [false, "not set up"];
      else if (d.scheduler.KeepAlive) {
        ok = r.running;
        text = ok ? "running" : "stopped";
      } else {
        ok = r.lastExit === null || r.lastExit === 0;
        text = ok ? (last ? "last " + dayTime(last) : "not run yet") : "last run failed";
      }
      return [{ name: d.title, ok, text }];
    }).concat([signOfLife(currentBeat(beat, service.started)), ...browserState()]);
  },
};

/** Which runtimes exist, whether the company is signed in there and which models they offer. */
export function runtimeList(c: CeoConfig): Record<string, unknown>[] {
  return Object.entries(RUNTIMES).map(([name, rt]) => {
    const [ready, hint] = rt.ready(c);
    return { id: name, title: rt.title, ready, hint, models: rt.models(c) };
  });
}

export function settingsView(): Record<string, unknown> {
  const c = config();
  const s = (existsSync(mailFiles.sender) ? JSON.parse(readFileSync(mailFiles.sender, "utf8")) : {}) as Record<string, unknown>;
  const to = outreach.firstContactCountries();
  // HQ is a process of its own: the service forgets its count after each block, HQ's would show the old one for minutes
  forgetWeekTokens();
  return { reasoning: c.reasoning ?? "high", block_minutes: c.block_minutes ?? 90, conversation_k: Math.round(conversationLimit(c) / 1000),
    board_active: c.board_active !== false, activity: activity(c),
    mail_notices: c.mail_notices !== false, notice_mailbox: inbox.connectedMailbox(),
    night_rest: Boolean(c.night_rest), night_rest_from: c.night_rest_from ?? 22, night_rest_until: c.night_rest_until ?? 7,
    first_contacts_per_day: s.first_contacts_per_day ?? 10, runtime: c.runtime || DEFAULT_RUNTIME, model: c.model ?? null,
    freedom: Object.fromEntries(ACTIONS.map((k) => [k, freedom(k, c)])), preset: presetOf(c),
    weekly_report: c.weekly_report !== false, weekly_report_day: c.weekly_report_day ?? 1, weekly_report_hour: c.weekly_report_hour ?? 8,
    zentrale_language: ZENTRALE_LANGUAGES.find((l) => shippedTexts(l)?.locale === zentraleTexts()?.locale) ?? "English",
    zentrale_languages: ZENTRALE_LANGUAGES,
    ceo_picture: typeof c.picture === "string" ? c.picture : null, ceo_tone: typeof c.tone === "string" ? c.tone : "",
    pictures: pictures(), tones: TONES, model_plan: typeof c.model_plan === "string" ? c.model_plan : "best",
    token_cap_week: Math.round((tokenCap(c) ?? 0) / 1_000_000), week_tokens: Math.round(weekTokens() / 100_000) / 10,
    runtimes: runtimeList(c), countries: Object.entries(outreach.FIRST_CONTACT_COUNTRIES).map(([code, v]) => ({ code, name: v.split(" (")[0],
      to: code in to })) };
}

/** The CEO's welcome (written at the setup), for HQ's first opening; null for a company without one. */
export function welcomeView(): { greeting: string; intros: Record<string, string>; seen: boolean } | null {
  const w = readJson<{ greeting?: string; intros?: Record<string, string>; seen?: boolean } | null>(join(paths.state, "welcome.json"), null);
  return w?.greeting ? { greeting: w.greeting, intros: w.intros ?? {}, seen: Boolean(w.seen) } : null;
}

/** The founder has seen the welcome; HQ opens normally from now on. */
export function welcomeSeen(): boolean {
  const file = join(paths.state, "welcome.json");
  const w = readJson<Record<string, unknown> | null>(file, null);
  if (!w) return false;
  writeJson(file, { ...w, seen: true });
  return true;
}

/** A file the CEO gave the founder with a message, by the message's time and its place there; checked again like at sending. */
export function chatFile(time: string, n: number): string | null {
  const path = dialog().find((m) => m.source === "ceo" && m.time === time && m.files?.[n])?.files?.[n];
  return path ? founderFile(config(), path) : null;
}

export function situation(): Record<string, unknown> {
  const k = quota();
  const z = humansCounts(today());
  const metrics = readJson<Record<string, { value?: number }>>(ceoFiles.metrics, {});
  // what the CEO already took, then what still waits in its inbox: the founder's message shows as soon as it is sent
  const said = [...jsonlTail<{ source?: string; time?: string; text?: string; files?: string[] }>(ceoFiles.founderArchive, 14),
    ...jsonlTail<{ source?: string; time?: string; text?: string; files?: string[] }>(ceoFiles.founderInbox, 14)].slice(-14);
  const chat = said.map((m) => ({
    source: m.source === "ceo" ? "ceo" : "you", t: (m.time ?? "").slice(11, 16), day: (m.time ?? "").slice(0, 10), text: long(m.text),
    ...(m.source === "ceo" && m.files?.length ? { files: m.files.map((f, i) => ({ name: basename(f), url: `/chatfile?t=${encodeURIComponent(m.time ?? "")}&n=${i}` })) } : {}) }));
  const service = serviceControl.status("service");
  const beat = lastBeat();
  const lastCeo = [...chat].reverse().find((m) => m.source === "ceo");
  return {
    now: isoLocal(unitNow(), "minutes"), folder: folderKey(), studio: config().studio ?? "", founder: config().founder ?? "", next_block: nextBlock(), paused: existsSync(join(paths.state, "PAUSE")),
    signed_out: noneSignedIn(config()), service_down: serviceDown(service, beat),
    // whether the founder also talks with the team in Telegram (without reading the bot's token)
    telegram: credentials.has("telegram-bot"),
    welcome: welcomeView(),
    numbers: { reached: (z.person ?? 0) + (z.public ?? 0), replies: z.reply ?? 0, payments: metrics.paying_customers?.value ?? 0,
      turnover: monthTurnover() },
    history: history(), for_you: forYou(), decided_mails: decidedMails(), replies: replies(), board: board(),
    ceo: lastCeo ? { t: lastCeo.t, sentence: leadSentence(lastCeo.text) } : null, deadlines: deadlines(),
    tracks: Object.fromEntries(Object.entries(readTracks()).map(([key, v]) => [key, v && typeof v === "object" ? { ...v, short: brief(v.state, 120) } : v])),
    texts: zentraleTexts(), sales: salesView(), channels: channelEffort(), team: team(), tasks: tasks(), channel: channelLines(50, 20000), posts: postsView(12, 20000), comments: commentsView(), chat,
    quota: { percent: k.percent, reset: resetText(k) }, budget: budget(), ideas: ideasView(), updates: updatesView(), project_folders: projectFolders(), finance: finance(), limits: limits(),
    settings: settingsView(), shell: servicesView.list(service, beat), update: updateView(), for_sale: Object.values(forSale()).map((p) => ({ name: p.name, since: dayTime(p.since) })),
    requests: requestsView(), projects: projectsView(), orders_split: ordersSplit(), knowledge: knowledgeView(), routines: routinesView(),
    fallback: fallbackView(config()), config_history: configHistory(10).map((h) => ({ t: dayTime(h.time), message: h.message, files: h.files })),
  };
}

/** Text for editing, only if nothing in it would have to be masked (otherwise saving would write masks back). */
export function raw(path: string): string | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  return mask(text) === text ? text : null;
}

/** A file to expand: for the CEO its documents, for a unit its role, results and accesses; otherwise null. */
export function roleFile(whoId: string): Record<string, unknown> | null {
  const [c, bs] = unitSettingsOf();
  if (whoId === "ceo") {
    return { documents: DOCUMENTS.map(([i, title, f]) => {
      const path = i === "founder" ? unitSettings.founder : join(c.memory, f); // about you: the original the founder edits
      return { id: i, title, text: existsSync(path) ? long(readFileSync(path, "utf8")) : null, raw: i === "founder" ? raw(path) : null };
    }) };
  }
  const v = bs[whoId];
  if (!v) return null;
  const role = join(unitSettings.roles, whoId + ".md");
  const fixed = v.connections ?? {};
  const fixedValues = [...Object.values(fixed.apps ?? {}), ...(fixed.mcp ?? [])];
  const given = accesses()[whoId] ?? {};
  return { id: whoId, name: v.person || v.title, title: v.title, active: Boolean(v.active),
    role: existsSync(role) ? long(readFileSync(role, "utf8"), 12000) : null, role_raw: raw(role),
    settings: { reasoning: v.reasoning, block_minutes: v.block_minutes, quota_stop: v.quota_stop, model: v.model ?? null,
      minutes_per_day: v.minutes_per_day ?? 0, wake: v.wake, conversation_k: v.conversation_tokens ? Math.round(v.conversation_tokens / 1000) : 0,
      runtime: v.runtime || DEFAULT_RUNTIME, runtimes: runtimeList(c), picture: typeof v.picture === "string" ? v.picture : null,
      tone: typeof v.tone === "string" ? v.tone : "" },
    results: jsonlTail<{ time: string; what: string }>(join(home(), whoId + "_results.jsonl"), 5).reverse()
      .map((e) => ({ t: dayTime(e.time), what: short(e.what, 200) })),
    accesses: Object.entries(distributable(c)).sort(([a], [b]) => a.localeCompare(b))
      .map(([n, [, w]]) => ({ name: n, to: n in given || fixedValues.includes(w), fixed: fixedValues.includes(w) })),
    weekly_goal: v.self_directed ? weeklyGoalView(whoId) : null };
}

/** A self-directed unit's weekly goal for HQ: what, measured by, since, who set it, and whether it is old. */
function weeklyGoalView(whoId: string): Record<string, unknown> {
  const w = weeklyGoal(whoId);
  if (!w.goal) return { goal: null, measured_by: null, since: null, by: null, old: false };
  const old = (unitNow().getTime() - parseIso(w.since as string).getTime()) / 86_400_000 >= unitSettings.weeklyGoalDays;
  return { goal: w.goal, measured_by: w.measured_by || null, since: dayTime(w.since as string), by: w.by ?? "ceo", old };
}


/** The open requests between units, newest first. */
export function requestsView(): Record<string, unknown>[] {
  const [, bs] = unitSettingsOf();
  const who = (n: string) => bs[n]?.person ?? n;
  return Object.entries(allRequests()).filter(([, r]) => r.status === "open").reverse()
    .map(([id, r]) => ({ id, from: r.from, to: r.to, fromName: who(r.from), toName: who(r.to), text: long(r.text), t: dayTime(r.time) }));
}

/**
 * The thread of a unit's current work, oldest first: its order, the messages to and from it since then, its requests
 * and their answers, and its results. Null for an unknown unit.
 */
export function thread(who: string): Record<string, unknown> | null {
  const [, bs] = unitSettingsOf();
  if (!bs[who]) return null;
  const job = order(who);
  const since = job.since ?? "";
  const names: Record<string, string> = Object.fromEntries(Object.entries(bs).map(([k, v]) => [k, v.person || v.title || k]));
  Object.assign(names, { ceo: ceoName(), shell: heard("Shell") });
  const items: { time: string; kind: string; who: string; text: string }[] = [];
  if (job.text) items.push({ time: since, kind: "order", who: names[job.source === "shell" ? "shell" : "ceo"] ?? ceoName(), text: long(job.text, 3000) });
  for (const m of channel()) {
    if (m.time < since || (m.source !== who && m.to !== who)) continue;
    if (m.to === who && m.text.startsWith("Order: ")) continue; // the order itself is the first item
    items.push({ time: m.time, kind: m.source === who ? "sent" : "received", who: m.source === who ? `to ${names[m.to] ?? m.to}` : names[m.source] ?? m.source,
      text: long((m.source === "shell" ? heard(m.text) : m.text).replace(LINK, "(link)")) });
  }
  for (const r of jsonlTail<{ time: string; what: string; evidence?: string }>(join(home(), who + "_results.jsonl"), 50)) {
    if (r.time >= since) items.push({ time: r.time, kind: "result", who: names[who], text: long(`${r.what}${r.evidence ? ` (${r.evidence})` : ""}`) });
  }
  items.sort((a, b) => parseIso(a.time).getTime() - parseIso(b.time).getTime());
  return { id: who, name: names[who], open: Boolean(unitState(who).order_open || job.new), items: items.slice(-40).map((i) => ({ ...i, t: dayTime(i.time) })) };
}

/** A restarted service can still have its predecessor's heartbeat on disk. */
function currentBeat(last: string | null, started?: string): string | null {
  return last && started && parseIso(last) < parseIso(started) ? null : last;
}

/** The company service's last sign of life, for the list of services. */
function signOfLife(last: string | null): { name: string; ok: boolean; text: string } {
  const minutes = last ? (unitNow().getTime() - parseIso(last).getTime()) / 60_000 : Infinity;
  return { name: "Sign of life", ok: minutes <= livenessSettings.staleMinutes, text: last ? "last " + dayTime(last) : "none yet" };
}

/**
 * Why the company's service does not work, or null while it does: not set up, stopped, or running without a sign of
 * life for longer than the watch allows. Where HQ otherwise says the company runs, it says this instead. The demo has
 * no service.
 */
export function serviceDown(r = serviceControl.status("service"), last = lastBeat()): "not set up" | "stopped" | "silent" | null {
  if (process.env.AVS_DEMO) return null;
  if (!r.loaded) return "not set up";
  if (!r.running) return "stopped";
  // Before the first heartbeat, allow the same grace period from a known start.
  const since = currentBeat(last, r.started) ?? r.started;
  return since && (unitNow().getTime() - parseIso(since).getTime()) / 60_000 > livenessSettings.staleMinutes ? "silent" : null;
}

/**
 * The company's projects: phase (building or selling), how far the build plan is, and once it sells, its numbers; with the
 * founder's goal and rank, who worked on it this week, what its folder holds and its repository.
 */
export function projectsView(): Record<string, unknown>[] {
  const goals = projectGoals();
  const work = ordersByProject();
  const health = cockpitHealth();
  return projectStatuses(sales(), isoLocal(addDays(unitNow(), -7))).map((p) => {
    const g = goals.find((x) => x.name === p.name);
    const team = Object.entries(work[p.name] ?? {}).filter(([who]) => who).map(([who, n]) => ({ id: who, n })).sort((a, b) => b.n - a.n);
    return {
      ...p, for_sale: p.for_sale ? dayTime(p.for_sale) : null, ceo_plan: ceoPlan(p.name),
      outside: p.outside ? { t: dayTime(p.outside.time), text: p.outside.text } : null,
      rank: g?.rank ?? goals.length + 1, ranked: g?.ranked ?? false, ranks: goals.length, goal: g?.goal ?? "", paused: g?.paused ?? false,
      orders_7d: team.reduce((a, b) => a + b.n, 0), team, health: health(p.folder),
      repo: repoOf(p.folder, g?.repo ?? null), repo_given: Boolean(g?.repo), layout: layoutOf(p.folder),
      notes: (g?.notes ?? []).map((n) => ({ time: n.time, t: dayTime(n.time), text: n.text })),
      deadlines: (g?.deadlines ?? []).map((d) => {
        const days = Math.round((parseIso(d.until).getTime() - parseIso(today()).getTime()) / 86_400_000);
        return { what: d.what.replace(/ \(`.*$/, ""), until: strftime(parseIso(d.until), "%d.%m."), days };
      }),
    };
  }).sort((a, b) => a.rank - b.rank);
}

/** Where the orders of the last week went: per project, to work for all of them, and those that named none. */
export function ordersSplit(): { name: string; n: number }[] {
  return Object.entries(ordersByProject()).map(([name, units]) => ({ name, n: Object.values(units).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.n - a.n);
}

/** What the founder was told, on Telegram or only here, newest first. */
/** The shell's notices say "CEO"; a founder with an AI employee knows it by its name. */
export function withEmployeeName(text: string): string {
  const name = ceoName();
  return name === "CEO" ? text : text.replace(/^CEO(?=: | has a task for you: )/, name).replace(/^I stopped the CEO: it tried /, `I stopped ${name}: it tried `)
    .replace(/^The CEO is stopped until you write to it: /, `${name} is stopped until you write to it: `).replace(/\bThe CEO (?=proposes a new project: |started a new product: |wrote a plan for |changed its plan for |approved post |brought in |switched off )/g, `${name} `)
    .replace(/^New weekly goal of the CEO:/, `New weekly goal of ${name}:`);
}

export function updatesView(n = 30): Record<string, unknown>[] {
  return jsonlTail<{ time: string; kind: string; text: string }>(updatesFile(), n).reverse()
    .map((u) => ({ t: dayTime(u.time), kind: u.kind, text: long(withEmployeeName(u.text).replace(LINK, "(link)")) }));
}

/** The files of the shared knowledge, newest change first, with their first line. */
/**
 * The entries of a knowledge file: each starts on a new line with a date, the writer and the text (separated by "·"), optionally as a
 * list item. Lines without a date belong to the entry before.
 */
export function knowledgeEntries(text: string): { date: string | null; who: string | null; text: string }[] {
  const people = new Set(Object.values(unitSettingsOf()[1]).map((v) => (v.person || "").toLowerCase()).concat(["ceo"]));
  const out: { date: string | null; who: string | null; text: string }[] = [];
  for (const raw of text.replace(/^#.*$/gm, "").split(/\n(?=- |\d\d\.\d\d\.\d{4})/)) {
    const line = raw.replace(/^- /, "").trim();
    if (!line) continue;
    const m = /^(\d\d\.\d\d\.\d{4})\s*·\s*([^·,.\n]+)(?:,\s*[^·.,\n]{1,30}\.)?\s*·?\s*([\s\S]*)$/.exec(line);
    const name = m?.[2]?.trim() ?? "";
    if (m && people.has(name.toLowerCase())) out.push({ date: m[1], who: name, text: m[3].trim() });
    else if (m) out.push({ date: m[1], who: null, text: line.slice(m[1].length).replace(/^\s*·\s*/, "") });
    else out.push({ date: null, who: null, text: line });
  }
  return out;
}

export function knowledgeView(): Record<string, unknown>[] {
  const dir = knowledge.folder();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => !n.startsWith(".") && FILE_ENDINGS.includes(extname(n).toLowerCase()))
    .map((n) => ({ n, st: statSync(join(dir, n)) })).filter(({ st }) => st.isFile())
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
    .map(({ n, st }) => {
      const text = readFileSync(join(dir, n), "utf8");
      const first = text.split("\n").find((l) => l.trim() && !l.startsWith("#")) ?? "";
      const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? n.replace(/\.[^.]+$/, "");
      const found = knowledgeEntries(text);
      const authors = [...new Set(found.map((e) => e.who).filter((w): w is string => Boolean(w)))];
      const newest = [...found].reverse().find((e) => e.who) ?? found.at(-1);
      return { name: n, path: join(dir, n), line: short(first, 140), t: dayTime(isoLocal(st.mtime)), lines: text.split("\n").length,
        title, entries: found.length, authors, excerpt: newest ? short(newest.text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, ""), 220) : "" };
    });
}

/** The last blocks of the CEO or a unit: when, why, how long, how it ended. Null for an unknown one. */
export function runsView(who: string, n = 15): Record<string, unknown>[] | null {
  if (who !== "ceo" && !unitSettingsOf()[1][who]) return null;
  const dir = join(paths.logs, who);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((b) => /^\d{8}-\d{6}/.test(b)).sort().reverse().slice(0, n).map((b) => {
    const prompt = existsSync(join(dir, b, "prompt.md")) ? readFileSync(join(dir, b, "prompt.md"), "utf8") : "";
    // blocks from before the switch to this code wrote German field names
    const trigger = /^(?:Trigger|Auslöser): (.*)$/m.exec(prompt)?.[1] ?? "";
    const outcomeFile = join(dir, b, "outcome.json");
    const raw = readJson<Record<string, unknown>>(outcomeFile, {});
    const o = { reason: (raw.reason ?? raw.grund) as string | null | undefined, stopped: (raw.stopped ?? raw.gestoppt) as string | null | undefined,
      reply: (raw.reply ?? raw.antwort) as boolean | undefined };
    const start = parseIso(`${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)}T${b.slice(9, 11)}:${b.slice(11, 13)}:${b.slice(13, 15)}`);
    const running = !existsSync(outcomeFile);
    const minutes = running ? null : Math.max(0, Math.round((statSync(outcomeFile).mtime.getTime() - start.getTime()) / 60_000));
    const end = running ? "running" : o.stopped ? `stopped: ${o.stopped}` : !o.reply ? "no answer" : o.reason ? `interrupted: ${o.reason}` : "done";
    return { id: b, t: dayTime(isoLocal(start)), trigger: short(trigger, 160), minutes, end, ok: running || (Boolean(o.reply) && !o.stopped) };
  });
}

/** The routines the CEO set, for HQ. */
export function routinesView(): Record<string, unknown>[] {
  const [, bs] = unitSettingsOf();
  return Object.entries(allRoutines()).map(([id, r]) => ({ id, unit: r.unit, name: bs[r.unit]?.person ?? r.unit, when: r.when, text: long(r.text),
    last: r.last ? dayTime(r.last) : null }));
}
