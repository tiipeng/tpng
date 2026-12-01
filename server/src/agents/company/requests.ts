import { join } from "node:path";
import { isoLocal, parseIso, paths, readJson, writeJson } from "@avs/core";
import { deliver } from "../units/messages.js";
import { label, resolveUnit, settings, unitNow } from "../units/settings.js";

/**
 * Requests between units: one unit needs something from another. Unlike a message, a request stays open until the
 * other unit answers it, and both see it in every block until then. Requests to the CEO stay messages.
 */

export interface Request {
  from: string;
  to: string;
  text: string;
  time: string;
  status: "open" | "done" | "closed";
  answer?: string;
  done?: string;
  /** Who closed it without a result and why. */
  closed_by?: string;
  why?: string;
}

const file = () => join(paths.state, "requests.json");
export const allRequests = (): Record<string, Request> => readJson<Record<string, Request>>(file(), {});
const save = (r: Record<string, Request>) => writeJson(file(), r);

/** Opens a request from one unit to another and wakes the recipient. Returns a note for the sender. */
export function openRequest(from: string, toText: string, text: string): string {
  const [, bs] = settings();
  if (toText.trim().toLowerCase() === "ceo") {
    // the CEO answers with a message, not in a request field
    const [ok, note] = deliver(from, "ceo", `Request from ${label(bs[from])}: ${text.trim()}\nAnswer ${bs[from].person ?? from} with a message.`, true);
    return ok ? "Your request is with the CEO; it is woken and answers with a message." : note;
  }
  const to = resolveUnit(toText.trim(), bs);
  if (!to || !bs[to].active) return `Request to ${toText} not opened: no such active colleague.`;
  if (to === from) return "A request to yourself is not opened.";
  const all = allRequests();
  const id = `r${Object.keys(all).length + 1}`;
  all[id] = { from, to, text: text.trim().slice(0, 2000), time: isoLocal(unitNow(), "minutes"), status: "open" };
  save(all);
  deliver(from, to, `Request ${id} from ${label(bs[from])}: ${text.trim()}\nAnswer it in the field answers (id ${id}) when it is done.`, true);
  return `Request ${id} to ${label(bs[to])} is open.`;
}

/** Closes a request with the answer and wakes the one who asked. Returns a note for the one who answers. */
export function answerRequest(by: string, id: string, text: string): string {
  const all = allRequests();
  const r = all[id];
  if (!r || r.to !== by) return `Request ${id} not answered: it is not a request to you.`;
  if (r.status === "done") return `Request ${id} was already answered.`;
  Object.assign(r, { status: "done", answer: text.trim().slice(0, 2000), done: isoLocal(unitNow(), "minutes") });
  save(all);
  const [, bs] = settings();
  deliver(by, r.from, `Answer to your request ${id} (${r.text.slice(0, 120)}): ${text.trim()}`, true);
  return `Request ${id} of ${bs[r.from] ? label(bs[r.from]) : r.from} answered.`;
}

/**
 * Closes a request without its result: the one who asked when it is no longer needed, the one asked when its condition
 * did not occur or it cannot be done. The other side is told why. Returns a note for the one who closes it.
 */
export function closeRequest(by: string, id: string, why: string): string {
  const all = allRequests();
  const r = all[id];
  if (!r || (r.from !== by && r.to !== by)) return `Request ${id} not closed: it is not a request from or to you.`;
  if (r.status !== "open") return `Request ${id} is no longer open.`;
  const reason = why.trim().slice(0, 600);
  if (!reason) return `Request ${id} not closed: say why.`;
  Object.assign(r, { status: "closed", closed_by: by, why: reason, done: isoLocal(unitNow(), "minutes") });
  save(all);
  const [, bs] = settings();
  const other = r.from === by ? r.to : r.from;
  deliver(by, other, `${r.from === by ? "Withdrawn" : "Closed without a result"}: request ${id} (${r.text.slice(0, 120)}). Why: ${reason}`, false);
  return `Request ${id} closed; ${bs[other] ? label(bs[other]) : other} is told why.`;
}

const DAY = 86_400_000;

/** Open requests to and from a unit, as lines for its block; one open for days says how long. */
export function requestLines(name: string): string[] {
  const open = Object.entries(allRequests()).filter(([, r]) => r.status === "open");
  const [, bs] = settings();
  const who = (n: string) => (bs[n] ? label(bs[n]) : n);
  const since = (r: Request) => {
    const days = Math.floor((unitNow().getTime() - parseIso(r.time).getTime()) / DAY);
    return `since ${r.time.slice(5, 16).replace("T", " ")}${days >= 2 ? `, open ${days} days` : ""}`;
  };
  return [
    ...open.filter(([, r]) => r.to === name).map(([id, r]) => `- ${id} to you from ${who(r.from)} (${since(r)}): ${r.text}`),
    ...open.filter(([, r]) => r.from === name).map(([id, r]) => `- ${id} from you to ${who(r.to)} (${since(r)}): ${r.text}`),
  ];
}
