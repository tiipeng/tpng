import { join } from "node:path";
import { alone, FOLDER_LEFT, FOLDER_LEFT_ONLINE, folderKey, isoLocal, log, parseIso, paths, readJson, strftime, writeJson } from "@avs/core";
import { ceoPublish } from "@avs/hosting";
import { outreach } from "@avs/mail";
import type { CeoConfig } from "@avs/shared";
import { config, notify } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { leaveComment, sendReply } from "./comments.js";
import { mailDoubt } from "./outgoing.js";
import { recordOutside } from "../units/outside.js";
import { postDecision, posts, settlePosts } from "../units/posts.js";
import { unitNow } from "../units/settings.js";

/**
 * The founder's freedom settings: per kind of action that reaches outside, whether the company does it itself, asks
 * first or never does it ("freedom" in ceo.json; what is not set is "self"). An action that has to ask waits as an
 * approval: the founder allows or refuses it in HQ ("For you") or on Telegram ("yes f3"), and only then
 * does the shell carry it out. Money is spent by the agents themselves, so for it the setting is a rule they are told.
 */

export const ACTIONS = ["mail", "contact", "post", "publish", "spend"] as const;
export type Action = (typeof ACTIONS)[number];
export const LEVELS = ["self", "ask", "never"] as const;
export type Level = (typeof LEVELS)[number];

export const ACTION_NAMES: Record<Action, string> = {
  mail: "Sending mails", contact: "Writing to new people (first contact)", post: "Posting on the company accounts", publish: "Putting the website live", spend: "Spending money",
};

export function freedom(kind: Action, c: Partial<CeoConfig> = config()): Level {
  const v = (c as { freedom?: Record<string, unknown> }).freedom?.[kind];
  return LEVELS.includes(v as Level) ? (v as Level) : "self";
}

const STRICT: Record<Level, number> = { self: 0, ask: 1, never: 2 };

/**
 * Which setting decides a mail: a first contact (someone the company has not been in touch with) is held by the
 * stricter of "mail" and "contact"; every other mail by "mail". [kind, level]
 */
export function mailFreedom(m: { first_contact?: unknown }, c: Partial<CeoConfig> = config()): ["mail" | "contact", Level] {
  const mail = freedom("mail", c);
  if (!m.first_contact) return ["mail", mail];
  const contact = freedom("contact", c);
  return STRICT[contact] > STRICT[mail] ? ["contact", contact] : ["mail", mail];
}

/** Ready-made settings, so nobody has to set every switch: the freedom per kind of action and the company's activity. */
export const PRESETS: Record<string, { freedom: Record<Action, Level>; activity: string }> = {
  careful: { freedom: { mail: "ask", contact: "ask", post: "ask", publish: "ask", spend: "never" }, activity: "calm" },
  balanced: { freedom: { mail: "self", contact: "ask", post: "self", publish: "ask", spend: "ask" }, activity: "active" },
  free: { freedom: { mail: "self", contact: "self", post: "self", publish: "self", spend: "self" }, activity: "full" },
};

/** The preset the current settings match, or null when the founder set them their own way. */
export function presetOf(c: Partial<CeoConfig> = config()): string | null {
  const activity = (c as { activity?: string }).activity ?? "calm";
  const hit = Object.entries(PRESETS).find(([, p]) => p.activity === activity && ACTIONS.every((k) => p.freedom[k] === freedom(k, c)));
  return hit ? hit[0] : null;
}

/**
 * The shell's handling of a mail an agent wants sent under the freedom settings: a note when it is held, else null. A
 * mail the company may send on its own is checked first (outgoing.ts); what the check doubts waits for the founder.
 */
export async function holdMail(m: { to: string; subject: string; text: string; in_reply_to?: string | null; first_contact?: unknown },
  who: string, label: string): Promise<string | null> {
  const [kind, level] = mailFreedom(m);
  if (level === "never") return refused(kind);
  if (level === "ask") return askFirst(kind, who, label, `mail to ${m.to}: ${m.subject}`, m);
  const doubt = await mailDoubt(m);
  return doubt ? askFirst(kind, who, label, `mail to ${m.to}: ${m.subject} (held: ${doubt})`, m) : null;
}

export interface Approval {
  id: string;
  kind: Exclude<Action, "spend">;
  /** The agent that wants it ("ceo" or a unit's name) and how it is called. */
  who: string;
  label: string;
  /** One line for the founder: what would go out. */
  summary: string;
  /** What the shell needs to carry it out: the mail, the website mode, the post's number or the answer to a comment. */
  payload: unknown;
  time: string;
  /**
   * begun: the founder said yes and it is being carried out, or that was cut off. unclear: nobody heard how it ended, so
   * it may have gone out. Only an open approval can be decided, so neither is ever carried out a second time.
   */
  status: "open" | "begun" | "allowed" | "refused" | "failed" | "unclear";
  decided?: string;
  result?: string;
  /** The attempt can outlive the process. Keep the start time, never a second copy of a draft. */
  sending?: { since: string; changed?: boolean };
}

const file = () => join(paths.state, "approvals.json");
export const approvals = (): Record<string, Approval> => readJson<Record<string, Approval>>(file(), {});
export const openApprovals = (): Approval[] => Object.values(approvals()).filter((a) => a.status === "open");

/** Changes the approvals as they are now: HQ and the service are two processes, and neither may undo what the other just wrote. */
function change<T>(edit: (all: Record<string, Approval>) => T): T {
  return alone(file(), () => {
    const all = approvals();
    const result = edit(all);
    writeJson(file(), all);
    return result;
  });
}

const note = (id: string, fields: Partial<Approval>): void => change((all) => void Object.assign(all[id], fields));

/** Count past the last number, even when an older entry is missing. */
export function nextNumber(ids: string[]): string {
  const next = ids.reduce((last, id) => Math.max(last, Number(id)), 0) + 1;
  if (!Number.isSafeInteger(next)) throw new Error("Invalid approval or post number");
  return String(next);
}

/** Parks an action for the founder's approval; returns the note for the agent. */
export function askFirst(kind: Approval["kind"], who: string, label: string, summary: string, payload: unknown): string {
  const id = change((all) => {
    const next = nextNumber(Object.keys(all));
    all[next] = { id: next, kind, who, label, summary, payload, time: isoLocal(unitNow()), status: "open" };
    return next;
  });
  log(`Approval f${id} asked: ${kind} by ${who}`);
  notify(`${label} wants to do something you approve first (f${id}): ${summary}\nReply "yes f${id}" or "no f${id}", or decide in HQ.`, "you");
  return `${ACTION_NAMES[kind]} needs ${config().founder}'s approval first: it waits as f${id}, and you hear the decision. Go on with other work meanwhile.`;
}

/** What an agent may not do at all; returns the note for it. */
export const refused = (kind: Action): string => `${ACTION_NAMES[kind]} is not allowed in this company (${config().founder}'s setting). Do not try other ways.`;

/** The answer to a comment an approval is about, or null. */
export const commentOf = (a: Approval): { comment: string; text: string } | null =>
  (a.kind === "post" && typeof a.payload === "object" ? a.payload as { comment: string; text: string } : null);

/** How the shell carries out an allowed approval; tests replace these. */
export const freedomActions = {
  mail: (m: outreach.OutgoingMail, byCeo: boolean): Promise<[boolean, string]> => outreach.ceoMail(m, byCeo),
  publish: (mode: string): Promise<[boolean, string]> => ceoPublish(mode),
};

/** Carries out an allowed approval. [ok, text] */
async function carryOut(a: Approval): Promise<[boolean, string]> {
  if (a.kind === "mail" || a.kind === "contact") return freedomActions.mail(a.payload as outreach.OutgoingMail, a.who === "ceo");
  if (a.kind === "publish") return freedomActions.publish(String(a.payload));
  const reply = commentOf(a);
  if (reply) return sendReply(reply.comment, reply.text, a.label);
  const text = await postDecision(String(a.payload), true, "", false, null, true);
  return [!/not decided|There is no post|already been decided/.test(text), text];
}

/** The mail an approval is about, or null. */
export const mailOf = (a: Approval): outreach.OutgoingMail | null => (a.kind === "mail" || a.kind === "contact" ? a.payload as outreach.OutgoingMail : null);

/** Takes an open approval out of "open", for good. Whoever gets true decides it: a second tap, HQ beside Telegram or a yes after a restart do not. */
const take = (id: string, fields: Partial<Approval>): boolean =>
  change((all) => all[id].status === "open" && Boolean(Object.assign(all[id], fields)));

/** The answer to a decision that came too late to count. */
export const TOO_LATE = /^Approval f\d+ has already been decided\./;

/**
 * The founder's decision on an approval; newText is a mail's text as the founder changed it, or with a no the reason. Returns the text for the
 * founder; the agent hears it as a message.
 */
export async function decideApproval(id: string, ok: boolean, newText?: string): Promise<string> {
  const a = approvals()[id.replace(/^f/i, "")];
  if (!a) return `There is no approval ${id}.`;
  return await decide(a, ok, newText?.trim())
    ?? `Approval f${a.id} has already been decided.${a.status === "unclear" ? ` ${a.result}` : ""}`;
}

/** The text for the founder, or null if the approval was no longer open. */
async function decide(a: Approval, ok: boolean, newText?: string): Promise<string | null> {
  const m = mailOf(a);
  const changed = Boolean(ok && m && newText && newText !== m.text.trim());
  if (changed) a.payload = { ...m, text: newText };
  let status: Approval["status"] = "refused";
  let text = `Not allowed: ${a.summary}`;
  const now = isoLocal(unitNow());
  const home = folderKey();
  // written before anything goes out, so that a process that ends on the way leaves it begun and not open
  if (!take(a.id, ok ? { status: "begun", sending: { since: now, changed: changed || undefined } }
    : { status, decided: now, result: text })) return null;
  if (ok) {
    const [done, result] = await carryOut(a).catch((e: Error): [boolean, string] => {
      if (folderKey() !== home) return [false, ""];
      // a mail that ends in an error never reached the provider (outreach.ceoMail) and waits as before; of the rest nobody knows
      if (m) note(a.id, { status: "open", sending: undefined });
      else unclear(a.id);
      throw e;
    });
    // how it ended belongs to the first company only; there it stays begun, and settleCutOff tells that nobody heard it
    if (folderKey() !== home) return m ? FOLDER_LEFT : FOLDER_LEFT_ONLINE;
    const lost = a.kind === "post" && posts()[String(a.payload)]?.status === "unclear"; // the platform's answer, see posts.ts
    status = lost ? "unclear" : done ? "allowed" : "failed";
    text = done ? result : `Allowed, but it did not work: ${result}`;
    note(a.id, { status, decided: isoLocal(unitNow()), result: text, payload: a.payload, sending: undefined });
    if (done && a.kind !== "post") recordOutside(a.label, result);
  } else if (commentOf(a)) {
    leaveComment(commentOf(a)!.comment);
  } else if (a.kind === "post") {
    await postDecision(String(a.payload), false, "", false, null, true);
    const p = posts()[String(a.payload)];
    if (p && p.status !== "rejected") {
      // the CEO had approved it, and it went out before this no
      note(a.id, { status: "failed", result: `Not allowed, but too late: post ${a.payload} had already been decided.` });
      return null;
    }
  }
  log(`Approval f${a.id} ${status}`);
  deliver("shell", a.who, `${config().founder} ${ok ? "allowed" : "did not allow"} f${a.id} (${ACTION_NAMES[a.kind].toLowerCase()}): ${text}`
    + (changed ? `\n${config().founder} changed your text first. Learn from it; this is the new one:\n${newText}` : !ok && newText ? `\n${config().founder} says: ${newText}` : "")
    + (ok ? "" : `\n${again(newText)}`), true);
  // the CEO gives the orders, so a no to a unit's action reaches it too; it wakes for it only when the founder said why
  if (!ok && a.who !== "ceo") {
    deliver("shell", "ceo", `${config().founder} did not allow f${a.id} of ${a.label} (${ACTION_NAMES[a.kind].toLowerCase()}): ${a.summary}`
      + (newText ? `\n${config().founder} says: ${newText}` : "") + `\n${again(newText)}`, Boolean(newText));
  }
  return `f${a.id}: ${text}`;
}

/** After ten minutes without confirmation, warn the founder. A late result may still arrive. */
const CARRY_MINUTES = 10;
export const underWay = (a: Approval): boolean =>
  a.status === "begun" && unitNow().getTime() - parseIso(a.sending!.since).getTime() < CARRY_MINUTES * 60_000;

/** Nobody heard how a begun approval ended: it stays that way, and the founder and whoever asked are told once. */
function unclear(id: string): void {
  const a = change((all) => {
    if (all[id]?.status !== "begun") return null;
    const since = all[id].sending!.since;
    const result = `It began on ${strftime(parseIso(since), "%d.%m. %H:%M")} and may have gone out, so it is not done a second time.`;
    return Object.assign(all[id], { status: "unclear", decided: since, result });
  });
  if (!a) return;
  const { result } = a;
  log(`Approval f${id} unclear`);
  notify(`You allowed this, and nobody heard how it ended (f${id}):\n${a.summary}\n${result}`, "problem");
  deliver("shell", a.who, `${config().founder} allowed f${id} (${ACTION_NAMES[a.kind].toLowerCase()}), and nobody heard how it ended: ${a.summary}\n${result} `
    + "Do not do it another way either. Ask for it once more only when it is certain that it did not go out.", true);
}

/** The service looks every minute for approvals and posts a restart or a crash cut off, its own and HQ's. */
export function settleCutOff(): void {
  try {
    for (const a of Object.values(approvals())) if (a.status === "begun" && !underWay(a)) unclear(a.id);
    settlePosts();
  } catch (e) {
    log(`Approvals cut off on the way not looked at: ${(e as Error).message}`);
  }
}

/** After a no: the same thing must not come back reworded or by another way. */
const again = (why?: string): string => `Do not try it again in another form or another way${why ? `, except as ${config().founder} says` : ""}; `
  + `if you think it should still happen, give ${config().founder} your reasons and wait for the answer.`;

/** Closes the approval for a post the founder decided another way (Telegram "yes 3"). False if it was decided before, in HQ a moment ago. */
export function closePostApproval(nr: string, ok: boolean): boolean {
  return change((all) => {
    const a = Object.values(all).find((x) => x.kind === "post" && String(x.payload) === String(nr));
    if (a && a.status !== "open") return false;
    if (a) Object.assign(a, { status: ok ? "allowed" : "refused", decided: isoLocal(unitNow()) });
    return true;
  });
}

/** The freedom settings that differ from "self", as lines for the agents' prompts; empty when everything is free. */
export function freedomNotes(c: Partial<CeoConfig> = config()): string[] {
  const founder = c.founder ?? "the founder";
  return ACTIONS.filter((k) => freedom(k, c) !== "self").map((k) => {
    const level = freedom(k, c);
    if (k === "spend") {
      return level === "never" ? `${founder}'s setting: never spend money, not even within the budget.`
        : `${founder}'s setting: before you spend money, ask ${founder} through a founder task and wait for the yes.`;
    }
    return level === "never" ? `${founder}'s setting: ${ACTION_NAMES[k].toLowerCase()} is not allowed.`
      : `${founder}'s setting: ${ACTION_NAMES[k].toLowerCase()} waits for ${founder}'s approval; the shell asks and tells you the decision.`;
  });
}
