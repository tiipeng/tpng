import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, paths, readJson, writeJson } from "@avs/core";
import { mask } from "@avs/runtimes";
import type { FounderTaskAnswer } from "@avs/shared";
import { ceoFiles, notify } from "../ceo/settings.js";
import { deliver, tooLongBy } from "../units/messages.js";
import { settings, unitNow } from "../units/settings.js";

/**
 * Tasks for the founder: a step only a human can do that can wait, prepared by the agent so the founder only acts. It
 * waits in HQ under "For you" without a deadline; the founder marks it done or not possible, and the agent is
 * woken to check the result itself. Live help at the Mac within minutes is the handoff (handoff.ts).
 */

export interface FounderTask {
  id: string;
  who: string;
  label: string;
  title: string;
  why: string;
  link: string;
  steps: string[];
  prepared: string[];
  done_when: string;
  time: string;
  /** How often the agent asked for it; a second request with the same title is added to the first. */
  asks: number;
  status: "open" | "done" | "not possible";
  answered?: string;
  /** The live request at the Mac it came from, when that expired without the founder. */
  from_handoff?: string;
  /** The project folder name of the product it serves, or "company". */
  product?: string;
}

const MAX_STEPS = 3;
const file = () => join(paths.state, "founder_tasks.json");
export const founderTasks = (): Record<string, FounderTask> => readJson<Record<string, FounderTask>>(file(), {});
const save = (all: Record<string, FounderTask>) => writeJson(file(), all);

const clean = (s: unknown, n: number) => mask(String(s ?? "").replace(/\s+/g, " ").trim()).slice(0, n);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const openFounderTasks = (who?: string): FounderTask[] =>
  Object.values(founderTasks()).filter((t) => t.status === "open" && (!who || t.who === who)).sort((a, b) => a.time.localeCompare(b.time));

/**
 * An agent hands the founder a prepared step. Returns the note for the agent. A task from an expired live request
 * (fromHandoff) goes without a Telegram message: the founder already has that one.
 */
/**
 * At most one task per product, and one company task open at a time: a way that needs the founder again and again is
 * the wrong way (once 35 tasks in 9 days). A task the founder could not do does not count.
 */
function overLimit(all: Record<string, FounderTask>, product: string): string | null {
  const tasks = Object.values(all).filter((x) => !x.from_handoff && x.status !== "not possible" && (x.product ?? "company") === product);
  if (product !== "company") {
    const had = tasks[0];
    return had ? `Task for the founder not set: the founder already has or had one for ${product} ("${had.title}"), and a product `
      + "gets one at most. Find a way the company can go alone." : null;
  }
  const open = tasks.find((x) => x.status === "open");
  return open ? `Task for the founder not set: a company task is already open ("${open.title}"), and one is open at a time. `
    + "Wait for its answer, or find a way without the founder." : null;
}

export function askFounder(who: string, label: string, t: Omit<FounderTaskAnswer, "product"> & { product?: string }, fromHandoff?: string): string {
  const title = clean(t.title, 120);
  const why = clean(t.why, 600);
  const link = clean(t.link, 500);
  const steps = (t.steps ?? []).map((s) => clean(s, 400)).filter(Boolean);
  const prepared = (t.prepared ?? []).map((s) => clean(s, 2000)).filter(Boolean).slice(0, 10);
  const doneWhen = clean(t.done_when, 400);
  const missing = [!title && "title", !why && "why", !steps.length && "steps", !doneWhen && "done_when"].filter(Boolean);
  if (missing.length) return `Task for the founder not set: ${missing.join(", ")} missing. Prepare it completely and set it again.`;
  if (steps.length > MAX_STEPS) {
    return `Task for the founder not set: ${steps.length} steps. Do everything you can yourself first; at most ${MAX_STEPS} steps stay for the founder.`;
  }
  if (link && !/^https?:\/\//.test(link)) return "Task for the founder not set: link must be a web address (https://…) or empty.";
  const all = founderTasks();
  const time = isoLocal(unitNow(), "minutes");
  const old = Object.values(all).find((x) => x.status === "open" && x.who === who && same(x.title, title));
  if (old) {
    Object.assign(old, { why, link, steps, prepared, done_when: doneWhen, asks: old.asks + 1 });
    save(all);
    return `Your task "${title}" is already with the founder; it now holds your new details. Wait for the answer and do not do it yourself meanwhile.`;
  }
  const product = clean(t.product, 120) || "company";
  // a plan changes: the agent's open task for the same product takes the new version, so HQ never shows the old one
  const mine = fromHandoff ? undefined : Object.values(all).find((x) => x.status === "open" && x.who === who && !x.from_handoff
    && (x.product ?? "company") === product);
  if (mine) {
    const before = mine.title;
    Object.assign(mine, { title, why, link, steps, prepared, done_when: doneWhen, asks: mine.asks + 1, time });
    save(all);
    notify(`${label} changed its task for you: ${title}${same(before, title) ? "" : ` (before: ${before})`}. In HQ under "For you".`, "you");
    return `Your open task "${before}" now reads "${title}"; the founder sees only the new version. Wait for the answer.`;
  }
  const limit = fromHandoff ? null : overLimit(all, product);
  if (limit) return limit;
  let id = `${time.replace(/\D/g, "").slice(0, 12)}-${who}`;
  for (let n = 2; id in all; n++) id = `${time.replace(/\D/g, "").slice(0, 12)}-${who}-${n}`; // two tasks in one minute
  all[id] = { id, who, label, title, why, link, steps, prepared, done_when: doneWhen, time, asks: 1, status: "open", product,
    ...(fromHandoff ? { from_handoff: fromHandoff } : {}) };
  save(all);
  if (!fromHandoff) notify(`${label} has a task for you: ${title}. ${why}${link ? `\n${link}` : ""}\nIn HQ under "For you"; no deadline.`, "you");
  return `The founder has the task "${title}" in HQ, without a deadline. You are woken when they answer; until then do not do it yourself.`;
}

export const answerTooLong = (n: number): string => `Your answer is too long, so nothing was sent and the task is still open. Characters too many: ${n}.`;

/** Who reads the founder's words about a task: the agent that asked, or the CEO while that unit is switched off, since the CEO hands its work on. */
export const readerOf = (t: FounderTask): string => (settings()[1][t.who]?.active ? t.who : "ceo");

/** Brings the founder's words about a task to whoever reads them, whole or not at all. True, or why nothing was sent. */
export function tellReader(t: FounderTask, text: string, via: string): true | string {
  if (readerOf(t) === "ceo") {
    const words = t.who === "ceo" ? text : `For ${t.label}, who is switched off; hand it on or act on it yourself. ${text}`;
    appendFileSync(ceoFiles.founderInbox, JSON.stringify({ time: isoLocal(unitNow()), text: words, in_reply_to: null, via }) + "\n");
    return true;
  }
  const over = tooLongBy(text);
  if (over) return answerTooLong(over);
  const [ok, why] = deliver("shell", t.who, text, true, "warn");
  return ok || why;
}

/**
 * The founder's answer: wakes the agent with it and closes the task. False if the task is unknown or answered, or why
 * nothing was sent; the task then stays open.
 */
export function answerFounderTask(id: string, possible: boolean, text: string, via: string): boolean | string {
  const all = founderTasks();
  const t = all[id];
  if (!t || t.status !== "open") return false;
  const said = text.trim() ? ` The founder wrote: ${text.trim()}` : "";
  const what = possible
    ? `The founder did your task "${t.title}". Check yourself that it worked (${t.done_when}), then continue.${said}`
    : `The founder could not do your task "${t.title}". Do not try it yourself; find another way or ask the CEO.${said}`;
  // the answer goes first: a task closed without it would wait for nobody and be checked by nobody
  const told = tellReader(t, what, via);
  if (told !== true) return told;
  t.status = possible ? "done" : "not possible";
  t.answered = isoLocal(unitNow(), "minutes");
  save(all);
  return true;
}

/** The agent's open tasks for its prompt; empty when there are none. */
export function founderTaskLines(who: string): string[] {
  const open = openFounderTasks(who);
  if (!open.length) return [];
  return ["", "## Your tasks with the founder (open; do not do them yourself meanwhile)",
    ...open.map((t) => `- since ${t.time.slice(8, 10)}.${t.time.slice(5, 7)}. ${t.time.slice(11, 16)}: ${t.title}`)];
}
