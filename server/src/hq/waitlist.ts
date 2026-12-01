import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { isoLocal, log, now, paths, readJson, writeJson } from "@avs/core";
import { outreach } from "@avs/mail";
import { website } from "@avs/hosting";
import type { WebsiteConfig } from "@avs/shared";
import { notify } from "../agents/ceo/settings.js";

/**
 * The website's waiting list. A visitor leaves an address with consent; the shell sends one mail with a link, and only a
 * confirmed address is on the list (double opt-in). The founder hears of every confirmed one. Limits keep the form from
 * becoming a way to send mail to strangers: per sender address of the request, per recipient and per hour overall.
 */

export interface WaitlistEntry {
  email: string;
  lang: string;
  source: string;
  time: string;
  token: string;
  sent: string | null;
  confirmed: string | null;
}
type List = { entries: Record<string, WaitlistEntry> };

export const waitlistSettings = {
  file: () => join(paths.state, "waitlist.json"),
  /** Requests per visitor and hour. */
  perVisitor: 5,
  /** Confirmation mails per hour, all visitors together. */
  mailsPerHour: 60,
  /** Hours before the same address gets the confirmation mail again. */
  resendHours: 24,
};

/** The sending of the confirmation mail; tests replace it. */
export const waitlistMail = {
  send: (to: string, subject: string, text: string): Promise<string> => outreach.deliveryMail(to, subject, text, []),
};

const EMAIL = /^[^\s@<>(),;:"[\]]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const recent: Record<string, number[]> = {};
const mailsSent: number[] = [];

const within = (times: number[], seconds: number) => times.filter((x) => Date.now() - x < seconds * 1000);
const list = (): List => readJson<List>(waitlistSettings.file(), { entries: {} });

/** The waiting list's settings from website.json, or null when the website has none. */
export function waitlistConfig(): NonNullable<WebsiteConfig["waitlist"]> | null {
  try {
    return website.config().waitlist ?? null;
  } catch {
    return null;
  }
}

const DEFAULT_MAIL = { subject: "Confirm your place on the {product} waiting list",
  text: "Thanks for your interest in {product}.\n\nPlease confirm your address with this link:\n{link}\n\nIf you did not ask for this, ignore this mail; "
    + "your address is deleted after 30 days." };

/** Forgets the limits (tests). */
export function resetWaitlistLimits(): void {
  for (const k of Object.keys(recent)) delete recent[k];
  mailsSent.length = 0;
}

/**
 * A request to join: [status, message]. 200 also for addresses that are already on the list, so the form does not tell
 * strangers who is on it.
 */
export async function joinWaitlist(fields: Record<string, string>, visitor: string, base: string): Promise<[number, string]> {
  const c = waitlistConfig();
  if (!c) return [404, "No waiting list."];
  if (fields.website) return [200, "ok"]; // the hidden field only machines fill in
  const email = String(fields.email ?? "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return [400, "Please enter a valid email address."];
  if (fields.consent !== "yes") return [400, "Please agree to receive the confirmation mail."];
  recent[visitor] = [...within(recent[visitor] ?? [], 3600), Date.now()];
  if (recent[visitor].length > waitlistSettings.perVisitor) return [429, "Too many tries. Please try again in an hour."];
  const lang = Object.hasOwn(c.mail, fields.lang ?? "") ? fields.lang : "en";
  pruneWaitlist();
  const l = list();
  const old = l.entries[email];
  if (old?.confirmed) return [200, "ok"];
  if (old?.sent && Date.now() - new Date(old.sent).getTime() < waitlistSettings.resendHours * 3600_000) return [200, "ok"];
  mailsSent.splice(0, mailsSent.length, ...within(mailsSent, 3600));
  if (mailsSent.length >= waitlistSettings.mailsPerHour) return [429, "Too many sign-ups right now. Please try again in an hour."];
  const entry: WaitlistEntry = { email, lang, source: String(fields.source ?? "").slice(0, 200), time: isoLocal(now()),
    token: old?.token ?? randomBytes(18).toString("base64url"), sent: null, confirmed: null };
  const mail = c.mail[lang] ?? DEFAULT_MAIL;
  const link = `${base}/public/waitlist/confirm?t=${entry.token}`;
  const fill = (s: string) => s.replaceAll("{product}", c.product).replaceAll("{link}", link);
  try {
    mailsSent.push(Date.now());
    await waitlistMail.send(email, fill(mail.subject), fill(mail.text));
  } catch (e) {
    log(`Waiting list: confirmation mail not sent: ${(e as Error).message.slice(0, 200)}`);
    return [503, "The confirmation mail could not be sent. Please try again later."];
  }
  entry.sent = isoLocal(now());
  l.entries[email] = entry;
  writeJson(waitlistSettings.file(), l);
  return [200, "ok"];
}

/** Confirms an address by its token; returns the page to go to, or null for an unknown token. */
export function confirmWaitlist(token: string): string | null {
  const c = waitlistConfig();
  if (!c || !/^[A-Za-z0-9_-]{20,40}$/.test(token)) return null;
  const l = list();
  const entry = Object.values(l.entries).find((e) => e.token === token);
  if (!entry) return null;
  if (!entry.confirmed) {
    entry.confirmed = isoLocal(now());
    writeJson(waitlistSettings.file(), l);
    const count = Object.values(l.entries).filter((e) => e.confirmed).length;
    notify(`New on the ${c.product} waiting list (${count} confirmed): ${entry.email}${entry.source ? `, from ${entry.source}` : ""}`, "done");
  }
  const domain = website.config().domain;
  return `https://${domain}${c.confirmed[entry.lang] ?? c.confirmed.en ?? "/"}`;
}

/** Unconfirmed addresses older than 30 days go; the confirmation mail promises it. */
export function pruneWaitlist(): void {
  const l = list();
  const old = Object.entries(l.entries).filter(([, e]) => !e.confirmed && Date.now() - new Date(e.time).getTime() > 30 * 86_400_000);
  if (!old.length) return;
  for (const [k] of old) delete l.entries[k];
  writeJson(waitlistSettings.file(), l);
}
