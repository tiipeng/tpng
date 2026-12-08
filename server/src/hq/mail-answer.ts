import { createHmac } from "node:crypto";
import { log } from "@avs/core";
import { getAddresses, inbox, outreach } from "@avs/mail";
import { approvals, decideApproval, mailOf, openApprovals, type Approval } from "../agents/company/freedom.js";
import { config, founderWords } from "../agents/ceo/settings.js";
import { deliver } from "../agents/units/messages.js";
import { hqKey, same } from "./auth.js";

/**
 * The founder decides a waiting mail by answering its notice with Yes or No, from any phone, without HQ. The notice's
 * subject carries a code only HQ's key makes: no agent can read that key, and the notice goes to nobody but the
 * mailbox itself. Only what the notice shows completely can be decided this way; everything else is decided in HQ.
 */

const CODE = /\[f(\d+)-([0-9A-F]{16})\]/;
const codeOf = (a: Approval): string => createHmac("sha256", hqKey.key()).update(`approval by mail ${a.id} ${a.time}`).digest("hex").slice(0, 16).toUpperCase();

/** May this approval be decided by mail: a mail without attachments that no check held back, seen whole in the notice? */
export function answerable(id: string | undefined): Approval | null {
  const a = openApprovals().find((x) => x.id === id);
  const m = a ? mailOf(a) : null;
  return a && m && !m.attachments?.length && !/\(held: /.test(a.summary) && m.text.length < 15_000 ? a : null;
}

export const answerTag = (a: Approval): string => `[f${a.id}-${codeOf(a)}]`;

/** What the founder wrote, without the quoted notice below it. */
function written(text: string): string[] {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim());
  const end = lines.findIndex((l) => /^>/.test(l) || /^(am|on)\b.*\b(schrieb|wrote)\b/i.test(l) || /^(am|on)\b.*<[^>]*$/i.test(l) || /^(-{5,}|_{5,})/.test(l) || /^\*?(von|from|gesendet|sent):/i.test(l));
  return (end < 0 ? lines : lines.slice(0, end)).filter(Boolean);
}

const CLOSING = /^(--|—|(viele|beste|liebe|herzliche|schöne)\b.*grüße|gruß|grüße|mit freundlichen|lg\b|vg\b|best\b|kind regards|regards|thanks|danke\b|von meinem|gesendet (von|mit)|sent from|get outlook|outlook für)/i;

/** yes, no with the reason, or words that decide nothing: a "yes" with anything but a greeting after it is no yes. */
export function readAnswer(text: string, founder = ""): { kind: "yes" | "no" | "words"; text: string } {
  const lines = written(text);
  const rest = lines.slice(1);
  const name = founder.trim().toLowerCase();
  const end = rest.findIndex((l) => CLOSING.test(l) || (name && l.toLowerCase().split(" ")[0] === name.split(" ")[0] && /^(\p{Lu}[\p{L}.-]*\s*){1,4}$/u.test(l)));
  const own = end < 0 ? rest : rest.slice(0, end);
  if (/^(ja|yes|ok|okay|senden|send)[\s.!]*$/i.test(lines[0] ?? "") && !own.length) return { kind: "yes", text: "" };
  const no = /^(nein|no|nicht senden|do not send)(?:[\s.,!:;–-]+(.*))?$/i.exec(lines[0] ?? "");
  if (no) return { kind: "no", text: [no[2] ?? "", ...own].join("\n").trim() };
  return { kind: "words", text: [lines[0] ?? "", ...own].join("\n").trim() };
}

/**
 * A mail that came into the company's mailbox: is it the founder's answer to a notice? True when it is one (or carries
 * a notice's code, whoever sent it), so it never reaches the team as a customer's mail.
 */
export async function founderAnswer(m: { from: string; subject: string; text: string; headers: Record<string, string> }): Promise<boolean> {
  const found = CODE.exec(m.subject);
  const a = found ? approvals()[found[1]] : undefined;
  if (!found || !a || !same(codeOf(a), found[2])) return false;
  // the notice itself and an automatic reply to it decide nothing, nor does anybody but the founder's own addresses
  if (m.headers["auto-submitted"] && m.headers["auto-submitted"] !== "no") return true;
  const own = inbox.ownership.ownAddresses().map((x) => x.toLowerCase());
  const senders = getAddresses(m.from).map(([, x]) => x.toLowerCase());
  if (senders.length !== 1 || !own.some((o) => o && (o === senders[0] || senders[0].endsWith("@" + o)))) {
    log(`Answer by mail to f${a.id} from a foreign address: ignored`);
    return true;
  }
  const say = founderWords.say;
  const tell = (text: string) => outreach.sending.noticeToSelf(`Re: f${a.id}`, say(text) + "\n").catch((e: Error) => log(`Notice by mail not sent: ${e.message}`));
  if (a.status !== "open") {
    await tell("This was already decided.");
    return true;
  }
  const answer = readAnswer(m.text, config().founder);
  if (answer.kind !== "words" && answerable(a.id)) {
    // an error here must not keep the mailbox from going on to the next mail
    await decideApproval(a.id, answer.kind === "yes", answer.text || undefined).catch((e: Error) => log(`Answer by mail to f${a.id} failed: ${e.message}`));
    if (approvals()[a.id]?.status !== (answer.kind === "yes" ? "allowed" : "refused")) await tell("The mail could not be sent. Please look in HQ.");
  } else {
    if (answer.text) deliver("shell", a.who, `${config().founder} on f${a.id} (${a.summary}), which still waits: ${answer.text.slice(0, 4000)}`, true);
    await tell("Passed on. The mail still waits and was not sent: answer only Yes or No, or decide in HQ.");
  }
  return true;
}
