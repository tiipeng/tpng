import { closeSync, constants, existsSync, lstatSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileOps } from "@avs/core";
import { getAddresses, unescapeHtml } from "./addresses.js";

/**
 * Matching of confidential confirmation mails and checking of confirmation links. A rule names one sender, one
 * recipient and a time window of at most an hour; a dialog rule also names the host its link must lead to and is
 * released exactly once. All changes are written atomically; within the service they never run concurrently.
 */

export interface ConfirmationRule {
  sender: string;
  recipient: string;
  start: string;
  until: string;
  dialog?: string;
  host?: string;
  request_running?: true;
  consumed?: true;
  aborted?: true;
}

const INVALID = "invalid rules for confidential confirmation mails";
const KEY_SETS = [
  ["sender", "recipient", "start", "until"],
  ["sender", "recipient", "start", "until", "dialog", "host"],
  ["sender", "recipient", "start", "until", "dialog", "host", "request_running"],
  ["sender", "recipient", "start", "until", "dialog", "host", "consumed"],
  ["sender", "recipient", "start", "until", "dialog", "host", "aborted"],
].map((k) => k.sort().join(","));
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/;

/** A stored time; times without an offset are rejected. */
function aware(value: unknown): Date {
  if (typeof value !== "string" || !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value)) throw new Error(INVALID);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(INVALID);
  return d;
}

const iso = (d: Date): string => {
  const s = d.toISOString();
  return (s.endsWith(".000Z") ? s.slice(0, 19) : s.slice(0, 23)) + "+00:00";
};

function rules(path: string): ConfirmationRule[] {
  try {
    let link = false;
    try {
      link = lstatSync(path).isSymbolicLink();
    } catch {
      // missing
    }
    if (link) throw new Error(INVALID);
    if (!existsSync(path)) return [];
    const list = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(list) || list.length > 100) throw new Error(INVALID);
    for (const rule of list as Record<string, unknown>[]) {
      if (!rule || typeof rule !== "object" || Array.isArray(rule) || !KEY_SETS.includes(Object.keys(rule).sort().join(","))) {
        throw new Error(INVALID);
      }
      if (["consumed", "aborted", "request_running"].some((f) => f in rule && rule[f] !== true)) throw new Error(INVALID);
      if ("dialog" in rule) {
        if (typeof rule.dialog !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(rule.dialog)
          || typeof rule.host !== "string" || rule.host.length > 253 || !HOST.test(rule.host)) throw new Error(INVALID);
      }
      for (const f of ["sender", "recipient"]) {
        if (typeof rule[f] !== "string" || !ADDRESS.test(rule[f] as string)) throw new Error(INVALID);
      }
      const span = aware(rule.until).getTime() - aware(rule.start).getTime();
      if (!(span > 0 && span <= 3600_000)) throw new Error(INVALID);
    }
    return list as ConfirmationRule[];
  } catch {
    throw new Error(INVALID);
  }
}

function matching(path: string, source: string, recipient: string, arrival: Date, confidentialReceiving = false) {
  const addresses = getAddresses(source);
  return rules(path).filter((rule) => addresses.length === 1
    && addresses[0][1].toLowerCase() === rule.sender.toLowerCase()
    && recipient.toLowerCase() === rule.recipient.toLowerCase()
    && new Date(rule.start) <= arrival
    && (arrival <= new Date(rule.until) || (confidentialReceiving && "dialog" in rule)));
}

/** Dialog mails stay protected from local disclosure even after they expire. */
export function confidential(path: string, source: string, recipient: string, arrival: Date): boolean {
  return matching(path, source, recipient, arrival, true).length > 0;
}

export function dialogRequired(path: string, source: string, recipient: string, arrival: Date): boolean {
  return matching(path, source, recipient, arrival, true).some((rule) => "dialog" in rule);
}

function write(path: string, list: ConfirmationRule[]): void {
  const tmp = join(dirname(path), `.rules.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
    rules(tmp);
    fileOps.rename(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The lock file next to the rules; refuses a symlink in its place. */
function withLock<T>(path: string, body: () => T): T {
  const fd = openSync(path + ".lock", constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    return body();
  } finally {
    closeSync(fd);
  }
}

function add(path: string, rule: ConfirmationRule): void {
  withLock(path, () => {
    const list = rules(path);
    const same = (a: ConfirmationRule, b: ConfirmationRule) => a.sender.toLowerCase() === b.sender.toLowerCase()
      && a.recipient.toLowerCase() === b.recipient.toLowerCase();
    for (const old of list) {
      if ("dialog" in rule || "dialog" in old) {
        // a late mail of the old dialog can also arrive in the new window
        if ("dialog" in rule && "dialog" in old && same(old, rule)) throw new Error("ambiguous registration");
        if (("dialog" in rule && old.dialog === rule.dialog) || (same(old, rule)
          && new Date(old.start) <= new Date(rule.until) && new Date(rule.start) <= new Date(old.until))) {
          throw new Error("ambiguous registration");
        }
      }
    }
    list.push(rule);
    write(path, list);
  });
}

/** Registers a rule atomically before a confirmation is requested. start and until are times with an offset. */
export function register(path: string, sender: string, recipient: string, start: Date | string, until: Date | string): void {
  const text = (d: Date | string) => (typeof d === "string" ? d : iso(d));
  add(path, { sender, recipient, start: text(start), until: text(until) });
}

/** Registers a time-limited dialog and its target host before the request. */
export function registerDialog(path: string, sender: string, recipient: string, dialog: string, host: string, seconds: number,
  requestRunning = false): void {
  if (!Number.isInteger(seconds) || !(seconds > 0 && seconds <= 3600)) throw new Error("invalid duration");
  // IMAP INTERNALDATE has only second precision; keep the whole registration second confidential
  const start = new Date(Math.floor(Date.now() / 1000) * 1000);
  const rule: ConfirmationRule = { sender, recipient, start: iso(start), until: iso(new Date(start.getTime() + seconds * 1000)),
    dialog, host };
  if (requestRunning) rule.request_running = true;
  add(path, rule);
}

/** Finds a single matching dialog rule; a sender field is no authentication. */
export function dialogRule(path: string, dialog: string, source: string, recipient: string, arrival: Date): ConfirmationRule | null {
  const hits = matching(path, source, recipient, arrival).filter((r) => r.dialog === dialog && "dialog" in r);
  const now = new Date();
  const hit = hits[0];
  return hits.length === 1 && !hit.consumed && !hit.aborted && !hit.request_running
    && new Date(hit.start) <= now && now <= new Date(hit.until) ? hit : null;
}

const equal = (a: ConfirmationRule, b: ConfirmationRule) => JSON.stringify(Object.entries(a).sort())
  === JSON.stringify(Object.entries(b).sort());

/** Releases the dialog exactly once; the receiving rule stays confidential. */
export function consumeDialog(path: string, dialog: string, source: string, recipient: string, arrival: Date, host: string): boolean {
  return withLock(path, () => {
    const rule = dialogRule(path, dialog, source, recipient, arrival);
    if (!rule || rule.host !== host) return false;
    const list = rules(path);
    const entry = list.find((e) => equal(e, rule));
    if (!entry) return false;
    entry.consumed = true;
    write(path, list);
    return true;
  });
}

/** Blocks the fetch without deleting the receiving rule for pending mails. */
export function abortDialog(path: string, dialog: string): boolean {
  return withLock(path, () => {
    const list = rules(path);
    const hits = list.filter((r) => r.dialog === dialog && "dialog" in r);
    if (hits.length !== 1 || hits[0].consumed || hits[0].aborted) return false;
    delete hits[0].request_running;
    hits[0].aborted = true;
    write(path, list);
    return true;
  });
}

/** Registers before the request; on failure only the confidential receiving stays. */
export async function requestDialog(path: string, sender: string, recipient: string, dialog: string, host: string,
  seconds: number, request: () => unknown): Promise<boolean> {
  if (typeof request !== "function") throw new Error("request not callable");
  registerDialog(path, sender, recipient, dialog, host, seconds, true);
  let succeeded = false;
  try {
    if ((await request()) === true) {
      withLock(path, () => {
        const list = rules(path);
        const hits = list.filter((r) => r.dialog === dialog);
        if (hits.length === 1 && hits[0].request_running === true && new Date() <= new Date(hits[0].until)) {
          delete hits[0].request_running;
          write(path, list);
          succeeded = true;
        }
      });
    }
  } catch {
    succeeded = false;
  } finally {
    if (!succeeded) abortDialog(path, dialog);
  }
  return succeeded;
}

/** href values of all <a> tags, every href attribute counted. */
function htmlLinks(html: string): string[] {
  const links: string[] = [];
  for (const tag of html.matchAll(/<a\b([^>]*)>/gi)) {
    for (const attr of tag[1].matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      links.push(unescapeHtml(attr[1] ?? attr[2] ?? attr[3] ?? ""));
    }
  }
  return links;
}

export interface MailForLink {
  id?: string;
  mailbox?: string;
  from?: string;
  text?: string | null;
  html?: string;
}

/** Returns only a clearly matched HTTPS link; makes no network calls. */
export function link(mail: MailForLink, mailId: string, sender: string, host: string): string | null {
  if (mail.id !== mailId || mail.mailbox !== "gmail") return null;
  const addresses = getAddresses(mail.from ?? "");
  if (addresses.length !== 1 || addresses[0][1].toLowerCase() !== sender.toLowerCase()) return null;
  const links = "html" in mail && typeof mail.html === "string" ? htmlLinks(mail.html)
    : [...(mail.text ?? "").matchAll(/https?:\/\/[^\s<>"']+/gi)].map((m) => m[0]);
  if (links.length !== 1) return null;
  const url = links[0];
  if ([...url].some((c) => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126) || url.includes("\\")) return null;
  const parts = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^#]*)(?:#(.*))?$/.exec(url);
  if (!parts) return null;
  const [, scheme, netloc, , fragment] = parts;
  if (scheme.toLowerCase() !== "https" || netloc.toLowerCase() !== host.toLowerCase() || netloc.includes("@") || fragment) {
    return null;
  }
  return url;
}
