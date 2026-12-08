import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { findProgram, isoLocal, log, paths, parseIso, readJson, writeJson } from "@avs/core";
import { browserHandoffPlan, browserProfileBusy, browserProfileOwner, codexChrome, founderChrome } from "@avs/runtimes";
import { notify } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { askFounder, openFounderTasks } from "./founder-tasks.js";
import { unitNow } from "../units/settings.js";

/**
 * Human help at this Mac: when an agent cannot go on without the founder in person (a sign-in, a passkey, a CAPTCHA,
 * a confirmation), it says so in its answer. The shell, not the agent, asks Temano for a private link, sends it to the
 * founder and wakes the agent once the founder hands back. Agents never run Temano themselves: its access key could
 * also create a link that shows this Mac to someone else.
 */

export interface Handoff {
  id: string;
  who: string;
  label: string;
  reason: string;
  url: string;
  time: string;
  status: "waiting" | "done" | "declined" | "failed" | "expired" | "gone";
  browser?: boolean;
  /** The visible browser of a browser handoff; the shell closes it when the founder hands back. */
  pid?: number;
  closing?: string;
  /** Without Temano: the founder takes the browser over in HQ (hq/browser.ts); url is the page to start at. */
  hq?: boolean;
}

const file = () => join(paths.state, "handoffs.json");
export const handoffs = (): Record<string, Handoff> => readJson<Record<string, Handoff>>(file(), {});
const save = (all: Record<string, Handoff>) => writeJson(file(), all);

/** The Temano command line; tests replace it. Null when Temano is not installed. */
export const temano = {
  run(args: string[]): { code: number; out: string } | null {
    const bin = findProgram("temano");
    if (!bin) return null;
    const r = spawnSync(bin, args, { encoding: "utf8", timeout: 30_000 });
    if (r.status !== 0 && args[0] !== "status") log(`Temano ${args[0]} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 200)}`);
    return { code: r.status ?? 1, out: (r.stdout ?? "").trim() };
  },
};

// A pid in saved state alone cannot identify a process after a service restart or pid reuse.
const launchedBrowsers = new Map<number, ChildProcess>();

/** A browser handoff holds the shared profile until the browser is closed; the shell closes it after the hand-back. */
export const browserHandoff = {
  launch: (path: string, args: string[]) => spawn(path, args, { detached: true, stdio: "ignore" }),
  owns: (pid: number) => launchedBrowsers.has(pid) && browserProfileOwner() === pid,
  alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  /** SIGTERM lets Chrome shut down and save its sign-ins; SIGKILL only when it does not end. */
  quit(pid: number, hard: boolean): void {
    try {
      process.kill(pid, hard ? "SIGKILL" : "SIGTERM");
    } catch {
      // already gone
    }
  },
  busy(): boolean {
    try {
      return browserProfileBusy();
    } catch {
      return true;
    }
  },
  /** Opens the visible browser; its process id, or null if it did not open. */
  async start(): Promise<number | null> {
    let plan: [string, string[]] | null;
    try {
      plan = browserHandoffPlan(() => {});
    } catch {
      return null;
    }
    if (!plan) return null;
    const proc = browserHandoff.launch(plan[0], plan[1]);
    if (proc.pid) launchedBrowsers.set(proc.pid, proc);
    return new Promise((resolve) => {
      let finished = false;
      const finish = (ok: boolean) => {
        if (finished) return;
        finished = true;
        if (ok) proc.unref();
        resolve(ok ? proc.pid ?? null : null);
      };
      proc.once("error", () => finish(false));
      proc.once("exit", () => {
        if (proc.pid && launchedBrowsers.get(proc.pid) === proc) launchedBrowsers.delete(proc.pid);
        finish(false);
      });
      proc.once("error", () => {
        if (proc.pid && launchedBrowsers.get(proc.pid) === proc) launchedBrowsers.delete(proc.pid);
      });
      setTimeout(() => {
        if (finished) return;
        let ready = false;
        try {
          ready = Boolean(proc.pid && browserHandoff.owns(proc.pid));
        } catch {
          // An unknown lock state cannot prove that a browser opened.
        }
        if (!ready) {
          proc.kill();
          finish(false);
        } else finish(true);
      }, 1000);
    });
  },
};

/** How long Chrome gets to shut down cleanly before the shell ends it hard. */
const CLOSE_SECONDS = 30;

const WAKE: Record<string, string> = {
  done: "The founder finished the step on this Mac and handed back. Check yourself that it worked, then continue.",
  declined: "The founder declined the step on this Mac. Do not try it again on your own; find another way or ask the CEO.",
  failed: "The handover on this Mac broke off. Do not continue on your own there; ask again later if it is still needed.",
  gone: "The request on this Mac is no longer known (Temano restarted). Ask again if it is still needed.",
};

/** The title of the waiting task a live request becomes when the founder was not there in time. */
const laterTitle = (why: string) => `At the Mac: ${why}`.slice(0, 120);

/** The note for an agent whose step already waits for the founder as a task; null if none does. */
function waitsAsTask(who: string, why: string): string | null {
  return openFounderTasks(who).some((t) => t.title === laterTitle(why))
    ? "This step already waits for the founder under \"For you\" in HQ; you are woken when they answer. Do not ask again."
    : null;
}

/**
 * A live request the founder did not take within its 15 minutes becomes a task without a deadline: it waits in the
 * HQ until the founder has time, and the answer wakes the agent. So the agent's preparation is not lost and the
 * founder is not asked again and again for the same step.
 */
function waitForFounder(h: Handoff): string {
  askFounder(h.who, h.label, {
    title: laterTitle(h.reason), why: "A live handover at this Mac expired after 15 minutes without you; the step waits for you now.",
    link: "", steps: [`At this Mac: ${h.reason}`, "Then mark this task done; the agent checks the result itself."], prepared: [],
    done_when: `The step at the Mac is done: ${h.reason}`,
  }, h.id);
  return "The founder was not at the Mac within 15 minutes. The step now waits for them under \"For you\" in HQ, "
    + "without a deadline; you are woken when they answer. Do not ask for live help with it again meanwhile; go on with "
    + "what does not need it.";
}

/** The open requests the founder answers in HQ's browser, oldest first. */
export const hqHandoffs = (): Handoff[] => Object.values(handoffs()).filter((h) => h.hq && h.status === "waiting");

/** After a request for help the agent waits for a live one; one that waits in HQ leaves it its own status. */
export function statusAfterHelp<T extends string>(who: string, status: T): T | "waiting" | "continue" {
  const open = Object.values(handoffs()).filter((h) => h.who === who && h.status === "waiting");
  return open.some((h) => !h.hq) ? "waiting" : open.length ? status : "continue";
}

/** A browser step for HQ: it waits there without a deadline. */
function askInHq(who: string, label: string, reason: string, page: string): string {
  const all = handoffs();
  const id = `hq-${randomBytes(4).toString("hex")}`;
  const url = URL.canParse(page) && /^https?:$/.test(new URL(page).protocol) ? page.slice(0, 2000) : "";
  all[id] = { id, who, label, reason, url, time: isoLocal(unitNow()), status: "waiting", browser: true, hq: true };
  save(all);
  notify(`${label} needs you in the company's browser: ${reason}\nIn HQ under "For you"; no deadline.`, "you");
  return "The founder finds your request in HQ and does the step in the shared browser there, without a deadline; you are woken when "
    + "they hand back. Go on with what does not need it.";
}

/** The founder handed back or declined in HQ; wakes the agent. False when the request is not open. */
export function endHandoff(id: string, status: "done" | "declined"): boolean {
  const all = handoffs();
  const h = Object.hasOwn(all, id) ? all[id] : null;
  if (!h?.hq || h.status !== "waiting") return false;
  h.status = status;
  save(all);
  deliver("shell", h.who, (status === "done"
    ? "The founder did the step in the shared browser and handed back; the browser is free. Check yourself that it worked, then continue."
    : "The founder declined the step in the shared browser. Do not try it again on your own; find another way or ask the CEO.")
    + ` (Your request: ${h.reason})`, true);
  return true;
}

/**
 * An agent asks for the founder in person. One open request per agent; the link goes to the founder on Telegram.
 * Returns the note for the agent.
 */
export function askForHelp(who: string, label: string, reason: string): string {
  const why = reason.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!why) return "Human help not requested: the reason is empty.";
  const waiting = waitsAsTask(who, why);
  if (waiting) return waiting;
  const all = handoffs();
  if (Object.values(all).some((h) => h.who === who && h.status === "waiting")) {
    return "Your request for human help is still open; the founder has the link. Wait for it.";
  }
  const r = temano.run(["create", "--agent", label, "--grund", why, "--ziel", "mac", "--timeout", "15m"]);
  let made: { id?: string; url?: string } = {};
  try {
    if (r?.code === 0) made = JSON.parse(r.out);
  } catch {
    // no answer from Temano
  }
  if (!made.id || !made.url) {
    return "Human help is not available on this Mac right now (Temano did not answer). Tell the CEO what you need."
      + (r ? "" : " A step on a web page works: ask again with browser true and the page.");
  }
  all[made.id] = { id: made.id, who, label, reason: why, url: made.url, time: isoLocal(unitNow()), status: "waiting" };
  save(all);
  notify(`${label} needs you at the Mac: ${why}\n${made.url}\nTap "Zurück an Agent" in Temano when you are done.`, "you");
  return "The founder has a link to take over this Mac. Leave the window as it is and do nothing there until you are woken.";
}

/** Open a new visible process with the same profile, not the agent's previous browser context. */
export async function askForBrowserHelp(who: string, label: string, reason: string, page = ""): Promise<string> {
  // the agents' browser is the founder's own Chrome: the tab is already open there, no second browser
  if (founderChrome() || codexChrome()) return askForHelp(who, label, reason);
  const why = reason.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!why) return "Human help not requested: the reason is empty.";
  const waiting = waitsAsTask(who, why);
  if (waiting) return waiting;
  const all = handoffs();
  if (Object.values(all).some((h) => h.who === who && h.status === "waiting")) {
    return "Your request for human help is still open; the founder has the link. Wait for it.";
  }
  const r = temano.run(["create", "--agent", label, "--grund", why, "--ziel", "mac", "--timeout", "15m"]);
  if (!r) return askInHq(who, label, why, page);
  let made: { id?: string; url?: string } = {};
  try {
    if (r?.code === 0) made = JSON.parse(r.out);
  } catch {
    // no answer from Temano
  }
  if (!made.id || !made.url) return "Human help is not available on this Mac right now (Temano did not answer). Tell the CEO what you need.";
  const pid = await browserHandoff.start();
  if (!pid) return "The visible browser is not available or the profile is busy; no handoff was sent. Try again later.";
  all[made.id] = { id: made.id, who, label, reason: why, url: made.url, time: isoLocal(unitNow()), status: "waiting", browser: true, pid };
  save(all);
  notify(`${label} needs you at the Mac: ${why}\n${made.url}\nFinish the step, then tap "Zurück an Agent" in Temano; the shell closes the browser. `
    + "If the service restarts, close the browser yourself before handing back.", "you");
  return "The founder has a link to the Mac. Wait until the shell wakes you; it closes that browser first.";
}

/** Checks the open requests; a finished one wakes its agent with what happened. Returns the ids that ended. */
export function handoffRound(): string[] {
  const all = handoffs();
  const ended: string[] = [];
  let changed = false;
  for (const h of Object.values(all).filter((x) => x.status === "waiting" && !x.hq)) {
    // `temano status` prints the state as one word; an unknown request or a stopped Temano prints none of them
    const r = temano.run(["status", h.id]);
    if (!r) continue; // Temano is gone from this Mac; nothing to decide now
    const word = r.out.split(/\s+/).at(-1) ?? "";
    const state = ["waiting", "done", "declined", "failed", "expired"].includes(word) ? word : "gone";
    if (!(state in WAKE) && state !== "expired") continue;
    if (h.browser && browserHandoff.busy()) {
      // closing the window leaves Chrome running on a Mac; after the hand-back the shell ends it itself
      if (h.pid && browserHandoff.owns(h.pid) && browserHandoff.alive(h.pid)) {
        const late = h.closing && unitNow().getTime() - parseIso(h.closing).getTime() > CLOSE_SECONDS * 1000;
        if (!h.closing || late) browserHandoff.quit(h.pid, Boolean(late));
        if (!h.closing) [h.closing, changed] = [isoLocal(unitNow()), true];
      }
      continue;
    }
    h.status = state as Handoff["status"];
    ended.push(h.id);
    if (state === "done") temano.run(["confirm", h.id]);
    deliver("shell", h.who, state === "expired" ? waitForFounder(h) : `${WAKE[state]} (Your request: ${h.reason})`, true);
  }
  if (ended.length || changed) save(all);
  return ended;
}
