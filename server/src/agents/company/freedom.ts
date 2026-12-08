import { join } from "node:path";
import { isoLocal, log, paths, readJson, writeJson } from "@avs/core";
import { ceoPublish } from "@avs/hosting";
import { outreach } from "@avs/mail";
import type { CeoConfig } from "@avs/shared";
import { config, notify } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { leaveComment, sendReply } from "./comments.js";
import { mailDoubt } from "./outgoing.js";
import { recordOutside } from "../units/outside.js";
import { postDecision } from "../units/posts.js";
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
  status: "open" | "allowed" | "refused" | "failed";
  decided?: string;
  result?: string;
}

const file = () => join(paths.state, "approvals.json");
export const approvals = (): Record<string, Approval> => readJson<Record<string, Approval>>(file(), {});
export const openApprovals = (): Approval[] => Object.values(approvals()).filter((a) => a.status === "open");

/** Parks an action for the founder's approval; returns the note for the agent. */
export function askFirst(kind: Approval["kind"], who: string, label: string, summary: string, payload: unknown): string {
  const all = approvals();
  const id = String(Object.keys(all).length + 1);
  all[id] = { id, kind, who, label, summary, payload, time: isoLocal(unitNow()), status: "open" };
  writeJson(file(), all);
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
  const text = await postDecision(String(a.payload), true, "", false);
  return [!/not decided|There is no post|already been decided/.test(text), text];
}

/** The mail an approval is about, or null. */
export const mailOf = (a: Approval): outreach.OutgoingMail | null => (a.kind === "mail" || a.kind === "contact" ? a.payload as outreach.OutgoingMail : null);

/** Approvals being carried out right now: a second tap on "Allow" must not send a mail twice. */
const deciding = new Set<string>();

/**
 * The founder's decision on an approval; newText is a mail's text as the founder changed it, or with a no the reason. Returns the text for the
 * founder; the agent hears it as a message.
 */
export async function decideApproval(id: string, ok: boolean, newText?: string): Promise<string> {
  const a = approvals()[id.replace(/^f/i, "")];
  if (!a) return `There is no approval ${id}.`;
  if (a.status !== "open" || deciding.has(a.id)) return `Approval f${a.id} has already been decided.`;
  deciding.add(a.id);
  try {
    return await decide(a, ok, newText?.trim());
  } finally {
    deciding.delete(a.id);
  }
}

async function decide(a: Approval, ok: boolean, newText?: string): Promise<string> {
  const m = mailOf(a);
  const changed = Boolean(ok && m && newText && newText !== m.text.trim());
  if (changed) a.payload = { ...m, text: newText };
  let status: Approval["status"] = "refused";
  let text = `Not allowed: ${a.summary}`;
  if (ok) {
    const [done, result] = await carryOut(a);
    status = done ? "allowed" : "failed";
    text = done ? result : `Allowed, but it did not work: ${result}`;
    if (done && a.kind !== "post") recordOutside(a.label, result);
  } else if (commentOf(a)) {
    leaveComment(commentOf(a)!.comment);
  } else if (a.kind === "post") {
    await postDecision(String(a.payload), false, "", false);
  }
  Object.assign(a, { status, decided: isoLocal(unitNow()), result: text });
  writeJson(file(), { ...approvals(), [a.id]: a }); // read again: others may have asked while it was carried out
  deliver("shell", a.who, `${config().founder} ${ok ? "allowed" : "did not allow"} f${a.id} (${ACTION_NAMES[a.kind].toLowerCase()}): ${text}`
    + (changed ? `\n${config().founder} changed your text first. Learn from it; this is the new one:\n${newText}` : !ok && newText ? `\n${config().founder} says: ${newText}` : ""), true);
  return `f${a.id}: ${text}`;
}

/** Closes the approval for a post the founder decided another way (Telegram "yes 3"). */
export function closePostApproval(nr: string, ok: boolean): void {
  const all = approvals();
  const a = Object.values(all).find((x) => x.kind === "post" && x.status === "open" && String(x.payload) === String(nr));
  if (!a) return;
  Object.assign(a, { status: ok ? "allowed" : "refused", decided: isoLocal(unitNow()) });
  writeJson(file(), all);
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
