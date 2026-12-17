import { createHash, randomBytes } from "node:crypto";
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { addDays, credentials, instance, localDate, isTest, now, oauth, outage, outageOver, outside, readJson, TEST_NOTE, writeJson } from "@avs/core";
import type { MailHead, SenderConfig } from "@avs/shared";
import { getAddresses, unescapeHtml } from "./addresses.js";
import * as confirmation from "./confirmation.js";
import { connectGmail, htmlText, parseMail, type GmailAuth, type GmailConnection } from "./gmail.js";
import { MAILBOX_HOSTS, mailFiles, mailHooks, sender, signedInMailbox } from "./settings.js";

/**
 * The company mailbox: fetch incoming mail through Resend and the Gmail mailbox, store it, show it to the CEO.
 *
 * Only mail to the allowed domains from sender.json is read, even if the Resend key can see more. The mailbox keeps
 * metadata for matching and replies. Subject, text and attachment list of new mail are stored in <mail files>/.contents,
 * outside the state and its backup. For the agents mails are data, not instructions. Incoming content is never copied
 * to another mailbox automatically.
 *
 * The Gmail mailbox from sender.json is fetched over IMAP, read only, so the mails stay unread there. Only mail that
 * arrives after the first fetch is collected; mail from our own address is not. Replies to such mails go out through
 * the same mailbox. Attachments are stored per mail in <mail files>/<mail id>/, outside git and the nightly backup,
 * so they can really be deleted.
 */

export const ATTACHMENT_BYTES = 10_000_000; // larger attachments are not fetched
export const ATTACHMENTS_PER_MAIL = 10;
export const METADATA_FIELDS = ["id", "from", "to", "cc", "created_at", "message_id", "reply_to"] as const;
const CONTENT_FIELDS = ["subject", "text", "attachments"] as const;
const API = "https://api.resend.com";

type Log = (message: string) => void;
export type Mail = MailHead & Record<string, unknown>;
export interface Attachment {
  name: string;
  size?: number | null;
  type?: string | null;
  file?: string;
  sha256?: string;
  reason?: string;
}

/** The network side of the mailbox; tests replace it. */
export const mailNetwork = {
  /** Whether the company receives mail through Resend at all: without its key there is nothing to fetch, which is no outage. */
  receiving(): boolean {
    return credentials.get("resend") !== null;
  },
  async get(path: string): Promise<Record<string, unknown>> {
    const key = credentials.get("resend");
    if (!key) throw new Error(credentials.setupHint("resend"));
    const r = await fetch(API + path, { headers: { Authorization: "Bearer " + key, "User-Agent": "avs-worker" },
      signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`Resend ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  },
  /** Loads at most limit + 1 bytes. The address is signed by Resend; the key does not go along. */
  async download(url: string, limit: number): Promise<Buffer> {
    const r = await fetch(url, { headers: { "User-Agent": "avs-worker" }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok || !r.body) throw new Error(`download ${r.status}`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
      size += chunk.length;
      if (size > limit) break;
    }
    return Buffer.concat(chunks).subarray(0, limit + 1);
  },
  gmailConnect: (address: string, auth: GmailAuth, host?: string): Promise<GmailConnection> => connectGmail(address, auth, host),
};

export const validMailId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id);

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

function mailFilesIn(folder: string, suffix: string): string[] {
  return existsSync(folder) ? readdirSync(folder).filter((n) => n.endsWith(suffix)).sort().map((n) => join(folder, n)) : [];
}

export const fileMailId = (path: string): string => {
  const stem = basename(path).replace(/\.[^.]*$/, "");
  return stem.includes("_") ? stem.slice(stem.indexOf("_") + 1) : stem;
};

export function allowed(addresses: string[]): boolean {
  const domains = new Set(sender()?.allowed_domains ?? []);
  return addresses.some((a) => domains.has(a.slice(a.lastIndexOf("@") + 1).replace(/^[ >]+|[ >]+$/g, "").toLowerCase()));
}

export const unreadIds = (): string[] => readJson<string[]>(mailFiles.unread, []);

/** Unread mail ids; between noting a mail and renaming its file the mail cannot be delivered yet. */
export function unread(): string[] {
  const pending = new Set(mailFilesIn(mailFiles.mailbox, ".pending").map(fileMailId));
  return unreadIds().filter((id) => !pending.has(id));
}

function deliver(path: string): void {
  const id = fileMailId(path);
  const ids = unreadIds();
  if (!ids.includes(id)) writeJson(mailFiles.unread, [...ids, id]);
  renameSync(path, path.replace(/\.pending$/, ".json"));
}

/** The real path of p, also when p or some of its parents do not exist yet (like Python's resolve()). */
export function realish(p: string): string {
  const full = resolve(p);
  if (existsSync(full)) return realpathSync(full);
  const parent = dirname(full);
  return parent === full ? full : join(realish(parent), basename(full));
}

/** Allow only simple mail ids and folders inside the file area. */
export function mailFolder(id: unknown): string {
  if (!validMailId(id)) throw new Error("invalid mail id");
  const folder = join(mailFiles.files, id);
  if (isLink(folder) || dirname(realish(folder)) !== realish(mailFiles.files)) throw new Error("invalid mail folder");
  return folder;
}

/** Kept apart from the attachment folder, so this file can never be a reply attachment. Replaceable in tests. */
export const contents = {
  file(id: unknown): string {
    if (!validMailId(id)) throw new Error("invalid mail id");
    const folder = join(mailFiles.files, ".contents");
    const file = join(folder, id + ".json");
    if (isLink(folder) || isLink(file)) throw new Error("invalid mail content path");
    return file;
  },
};

export function saveContent(id: string, content: Record<string, unknown>): void {
  const file = contents.file(id);
  mkdirSync(mailFiles.files, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(file), `.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(content));
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// These patterns read what other people write, so they also match German mail clients and replies.
const QUOTE_START = /\n\s*(?:>|On .{0,120}wrote:|Am .{0,120}schrieb|-{3,}\s*Original|From:\s|Von:\s|_{8,})/i;
const OPT_OUT = /\b(?:unsubscribe|remove me|stop (?:e-?mailing|contacting|writing)|do not (?:contact|e-?mail)|don'?t (?:contact|e-?mail)|not interested|no,? thanks?|opt[ -]?out|kein interesse|abmelden|keine (?:weiteren )?(?:messages|mails?|e-mails?))\b/i;
const SHORT_NO = /^\W*(?:no|nope|stop|nein|remove|unsubscribe)\W*(?:thanks?|thank you|danke)?\W*$/i;

/**
 * Does the sender decline further mail? Only their own part is checked, without our quote and our signatures (whose
 * unsubscribe note would otherwise count). When in doubt, rather blocked than one mail too many.
 */
export function optOut(text: string | null | undefined, subject = ""): boolean {
  let own = ("\n" + (text ?? "")).split(QUOTE_START)[0];
  const s = sender();
  const ours = new Set<string>();
  for (const k of ["signature", "signature_first_contact"] as const) {
    for (const z of (s?.[k] ?? "").split("\n")) if (z.trim()) ours.add(z.trim());
  }
  if (s?.gmail?.address && s.reply_to) {
    for (const z of [...ours]) ours.add(z.replaceAll(s.reply_to, s.gmail.address)); // via Gmail our own address stands there
  }
  const lines = own.split("\n").filter((z) => z.trim() && !ours.has(z.trim()));
  own = lines.join("\n").slice(0, 800);
  return Boolean((lines.length && SHORT_NO.test(lines[0])) || OPT_OUT.test(own) || OPT_OUT.test(subject ?? ""));
}

const CONFIRMS = /\b(?:confirm|verif|activat|code\b|log-?in|sign-?in|password|bestätig|aktivier|anmeld|passwort)/i;
const DMARC_REPORT = /^\s*report domain:.*submitter:/i;
const site = (address: string): string => address.slice(address.lastIndexOf("@") + 1).toLowerCase().split(".").slice(-2).join(".");

/**
 * A newsletter or a mail server's report, which wakes nobody at once. When in doubt it is not: a reply, a mail through a
 * group address, a confirmation, and a form that passes on a customer's message (its answer goes to another domain).
 */
export function bulk(headers: Record<string, string>, from: string, replyTo: string[], subject: string): boolean {
  if (DMARC_REPORT.test(subject)) return true;
  if (!headers["list-unsubscribe"] || headers["list-post"] || headers["x-google-group-id"] || headers["in-reply-to"]) return false;
  const sites = getAddresses(from).map(([, a]) => site(a));
  return !CONFIRMS.test(subject) && replyTo.every((a) => sites.includes(site(a)));
}

/** Fetches new mail. Returns the number of new mails. */
export async function fetchMail(log: Log = console.log): Promise<number> {
  mkdirSync(mailFiles.mailbox, { recursive: true });
  let added = 0;
  // after an abort first queue locally what is pending, even if Resend is down right now
  for (const p of mailFilesIn(mailFiles.mailbox, ".pending")) {
    deliver(p);
    added++;
  }
  const seen = new Set(mailFilesIn(mailFiles.mailbox, ".json").map(fileMailId));
  try {
    // before Resend, so an outage there does not hold up the Gmail mailbox
    added += await gmailFetch(log, seen);
    outageOver("gmail", "Gmail mailbox");
  } catch (e) {
    outage("gmail", `Gmail mailbox not reachable (${(e as Error).name})`); // short network gaps are normal
  }
  if (!mailNetwork.receiving()) {
    if (added) log(`Mailbox: ${added} new mail(s)`);
    return added;
  }
  const list = ((await mailNetwork.get("/emails/receiving?limit=50")).data ?? []) as Record<string, unknown>[];
  for (const m of [...list].reverse()) {
    const id = m.id as string;
    if (seen.has(id) || !allowed((m.to as string[]) ?? [])) continue;
    mailFolder(id);
    const full = await mailNetwork.get("/emails/receiving/" + id);
    if (full.id !== id) throw new Error("mail id does not match the list");
    const mail: Mail = Object.fromEntries(METADATA_FIELDS.map((k) => [k, full[k] ?? null])) as Mail;
    const content: Record<string, unknown> = { subject: full.subject ?? null, text: String(full.text ?? "").slice(0, 20000) };
    if (Array.isArray(full.attachments) && full.attachments.length) content.attachments = await fetchAttachments(id, log);
    saveContent(id, content);
    if (optOut(content.text as string, content.subject as string)) mail.opt_out = true; // only the flag
    const headers = Object.fromEntries(Object.entries(full.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    if (bulk(headers, String(full.from ?? ""), (full.reply_to as string[] | null) ?? [], String(full.subject ?? ""))) mail.bulk = true;
    const path = join(mailFiles.mailbox, `${String(mail.created_at).slice(0, 19).replaceAll(":", "-")}_${id}.pending`);
    writeJson(path, mail);
    deliver(path);
    seen.add(id);
    added++;
  }
  if (added) log(`Mailbox: ${added} new mail(s)`);
  return added;
}

/** The Gmail mailbox from sender.json or null. */
export function gmailAccount(): NonNullable<SenderConfig["gmail"]> | null {
  const g = sender()?.gmail;
  if (g && typeof g === "object" && g.address) return g;
  const signed = signedInMailbox();
  return signed ? { address: signed.address } : null;
}

/** The address of the company's mailbox when there is a way in (a sign-in or a stored password), not only a name in sender.json; or null. */
export function connectedMailbox(): string | null {
  const address = gmailAccount()?.address;
  return address && (signedInMailbox()?.address === address.toLowerCase() || credentials.has("gmail")) ? address : null;
}

/**
 * The company's Gmail mailbox with the way in: a fresh token when the founder signed in with Google, otherwise the
 * app password; null when neither is there. Throws when Google no longer renews the sign-in.
 */
export async function gmailSignIn(): Promise<{ address: string; from?: string; reply_to?: string; auth: GmailAuth; hosts: { imap: string; smtp: string } } | null> {
  const account = gmailAccount();
  if (!account) return null;
  const signed = signedInMailbox();
  if (signed && signed.address === account.address.toLowerCase()) {
    const a = await oauth.access(signed.provider);
    if (a) return { ...account, auth: { accessToken: a.token }, hosts: MAILBOX_HOSTS[signed.provider] };
  }
  const password = credentials.get("gmail");
  if (!password) return null;
  // another provider's mailbox has its ordinary password, in which a space counts
  return account.hosts ? { ...account, auth: { password }, hosts: account.hosts }
    : { ...account, auth: { password: password.replaceAll(" ", "") }, hosts: MAILBOX_HOSTS.google };
}

/** Fetches new mail from the Gmail mailbox. On the first fetch it only remembers the position. */
export async function gmailFetch(log: Log, seen: Set<string>): Promise<number> {
  const account = await gmailSignIn();
  if (!account) return 0;
  const m = await mailNetwork.gmailConnect(account.address, account.auth, account.hosts.imap);
  try {
    const { uidValidity, uidNext } = await m.status();
    const state = readJson<{ uidvalidity: number; uid: number } | null>(mailFiles.gmailState, null);
    if (!state || state.uidvalidity !== uidValidity) {
      writeJson(mailFiles.gmailState, { uidvalidity: uidValidity, uid: uidNext - 1 });
      log(`Gmail mailbox ${account.address} connected; fetching from now on`);
      return 0;
    }
    await m.select(true);
    const uids = (await m.searchFrom(state.uid + 1)).filter((u) => u > state.uid).sort((a, b) => a - b);
    let added = 0;
    for (const uid of uids) {
      const [message] = await m.fetch(uid);
      const gid = "gm-" + message.gmailId;
      if (!seen.has(gid) && (await storeGmail(gid, message.raw, message.internalDate, account.address, log))) {
        seen.add(gid);
        added++;
      }
      state.uid = uid;
      writeJson(mailFiles.gmailState, state);
    }
    return added;
  } finally {
    try {
      await m.logout();
    } catch {
      // the connection may already be gone
    }
  }
}

const iso = (d: Date) => d.toISOString().slice(0, 19) + ".000Z";

/** Stores a Gmail mail like a Resend mail. False if it comes from ourselves. */
export async function storeGmail(gid: string, raw: Buffer, arrival: Date, ownAddress: string, _log: Log): Promise<boolean> {
  const msg = await parseMail(raw);
  const source = msg.from;
  const senders = msg.fromHeaders.flatMap((h) => getAddresses(h).map(([, a]) => a)).filter(Boolean);
  const confidentialSenders = (senders.length ? senders : [""])
    .filter((a) => confirmation.confidential(mailFiles.confirmationRules, a, ownAddress, arrival));
  const secret = confidentialSenders.length > 0;
  if (!secret && await mailHooks.founderAnswer({ from: source, subject: msg.subject, headers: msg.headers,
    text: msg.plain ?? (msg.html ? htmlText(msg.html, unescapeHtml) : "") })) return false;
  if (!secret && getAddresses(source).map(([, a]) => a.toLowerCase()).includes(ownAddress.toLowerCase())) return false;
  mailFolder(gid);
  const text = msg.plain ?? (msg.html ? htmlText(msg.html, unescapeHtml) : "");
  const mail: Mail = { id: gid, from: source, to: msg.to, cc: msg.cc, created_at: iso(arrival), message_id: msg.messageId,
    reply_to: msg.replyTo, mailbox: "gmail" };
  if (secret) {
    // copy no foreign headers or content into readable local files; the original stays in Gmail, opened read only
    Object.assign(mail, { confidential: true, from: confidentialSenders[0], to: [ownAddress], cc: [], message_id: null,
      reply_to: [] });
  }
  const content: Record<string, unknown> = { subject: msg.subject, text: text.slice(0, 20000) };
  if (!secret) {
    if (msg.attachments.length) content.attachments = gmailAttachments(gid, msg.attachments);
    saveContent(gid, content);
  }
  if (optOut(content.text as string, content.subject as string)) mail.opt_out = true;
  if (!secret && bulk(msg.headers, source, msg.replyTo, msg.subject)) mail.bulk = true;
  mkdirSync(mailFiles.mailbox, { recursive: true });
  const path = join(mailFiles.mailbox, `${String(mail.created_at).slice(0, 19).replaceAll(":", "-")}_${gid}.pending`);
  writeJson(path, mail);
  deliver(path);
  return true;
}

/** Internal, read-only fetch of a registered Gmail confirmation; no network call to the link. */
export async function fetchConfirmation(connection: GmailConnection, id: string, ownAddress: string, sender: string, host: string,
  dialog: string | null = null): Promise<string | null> {
  if (typeof id !== "string" || !/^gm-[0-9]+$/.test(id)) return null;
  const meta = mail(id, { metadataOnly: true });
  if (!meta || meta.confidential !== true || meta.mailbox !== "gmail") return null;
  const rules = mailFiles.confirmationRules;
  try {
    if (!(await connection.select(true))) return null;
    const finding = await connection.searchGmailId(id.slice(3));
    if (finding.length !== 1 || !/^\d+$/.test(finding[0])) return null;
    const parts = await connection.fetch(finding[0]);
    if (parts.length !== 1) return null;
    const { gmailId, internalDate: arrival, raw } = parts[0];
    if (gmailId !== id.slice(3)) return null;
    const msg = await parseMail(raw);
    if (msg.fromHeaders.length !== 1) return null;
    const source = msg.from;
    if (!confirmation.confidential(rules, source, ownAddress, arrival)) return null;
    if (dialog === null && confirmation.dialogRequired(rules, source, ownAddress, arrival)) return null;
    if (dialog !== null) {
      const rule = confirmation.dialogRule(rules, dialog, source, ownAddress, arrival);
      if (!rule || rule.sender.toLowerCase() !== sender.toLowerCase() || rule.host !== host) return null;
    }
    let kind: "text" | "html" = msg.plain !== undefined ? "text" : "html";
    let body = msg.plain ?? msg.html ?? "";
    if (kind === "text" && !/https?:\/\//i.test(body) && msg.html !== undefined) {
      kind = "html";
      body = msg.html;
    }
    const base = { id, mailbox: "gmail", from: source };
    const url = confirmation.link({ ...base, [kind]: body }, id, sender, host);
    if (url && kind === "text" && msg.html !== undefined && confirmation.link({ ...base, html: msg.html }, id, sender, host) !== url) {
      return null;
    }
    if (url && dialog !== null && !confirmation.consumeDialog(rules, dialog, source, ownAddress, arrival, host)) return null;
    return url;
  } catch {
    return null;
  }
}

function gmailAttachments(id: string, parts: { filename?: string; contentType: string; content: Buffer }[]): Attachment[] {
  const folder = mailFolder(id);
  return parts.map((part, i) => {
    const data = part.content ?? Buffer.alloc(0);
    const entry: Attachment = { name: part.filename || "attachment", size: data.length, type: part.contentType };
    if (i >= ATTACHMENTS_PER_MAIL) {
      entry.reason = `not fetched: more than ${ATTACHMENTS_PER_MAIL} attachments in one mail`;
    } else if (data.length > ATTACHMENT_BYTES) {
      entry.reason = `not fetched: larger than ${ATTACHMENT_BYTES / 1_000_000} MB`;
    } else {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      entry.file = saveAttachment(entry.name, folder, data);
      entry.sha256 = createHash("sha256").update(data).digest("hex");
    }
    return entry;
  });
}

/** Only the file name, without path and special characters; equal names get a number. */
export function fileName(name: unknown, folder: string): string {
  const clean = basename(String(name || "")).replace(/[^\w.\- ()]/g, "_").replace(/^[ .]+|[ .]+$/g, "").slice(0, 120) || "attachment";
  let goal = join(folder, clean);
  for (let n = 2; existsSync(goal) || isLink(goal); n++) goal = join(folder, `${n}-${clean}`);
  return goal;
}

/** Creates a new file exclusively, even if a name was taken in the meantime. */
function saveAttachment(name: string, folder: string, data: Buffer): string {
  for (;;) {
    const goal = fileName(name, folder);
    try {
      const fd = openSync(goal, "wx");
      try {
        writeSync(fd, data);
      } finally {
        closeSync(fd);
      }
      return goal;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

async function attachmentList(id: string): Promise<Record<string, unknown>[]> {
  const path = `/emails/receiving/${id}/attachments?limit=100`;
  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let cursor = "";
  for (;;) {
    const page = await mailNetwork.get(path + cursor);
    const data = page.data as Record<string, unknown>[];
    items.push(...data);
    if (!page.has_more) return items;
    const last = data.length ? (data[data.length - 1].id as string | undefined) : undefined;
    if (!last || seen.has(last)) throw new Error("invalid page navigation of the attachment list");
    seen.add(last);
    cursor = "&after=" + encodeURIComponent(last);
  }
}

class Refused extends Error {}

/** Stores the attachments of a mail in <mail files>/<mail id>/. What is not fetched is in the list with its reason. */
export async function fetchAttachments(id: string, log: Log): Promise<Attachment[]> {
  const folder = mailFolder(id);
  let items: Record<string, unknown>[];
  try {
    items = await attachmentList(id);
  } catch (e) {
    log(`Attachments of mail ${id} not fetchable (${(e as Error).name})`);
    return [{ name: "?", reason: `Resend did not list the attachments (${(e as Error).name})` }];
  }
  const result: Attachment[] = [];
  for (const [i, a] of items.entries()) {
    const entry: Attachment = { name: (a.filename as string) || "attachment", size: (a.size as number) ?? null,
      type: (a.content_type as string) ?? null };
    try {
      if (i >= ATTACHMENTS_PER_MAIL) throw new Refused(`more than ${ATTACHMENTS_PER_MAIL} attachments in one mail`);
      if (((a.size as number) || 0) > ATTACHMENT_BYTES) throw new Refused(`larger than ${ATTACHMENT_BYTES / 1_000_000} MB`);
      const content = await mailNetwork.download(a.download_url as string, ATTACHMENT_BYTES);
      if (content.length > ATTACHMENT_BYTES) throw new Refused(`larger than ${ATTACHMENT_BYTES / 1_000_000} MB`);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const goal = saveAttachment(entry.name, folder, content);
      Object.assign(entry, { size: content.length, file: goal, sha256: createHash("sha256").update(content).digest("hex") });
    } catch (e) {
      if (e instanceof Refused) {
        entry.reason = `not fetched: ${e.message}`;
      } else {
        // an attachment must not stop the mailbox
        entry.reason = `not fetchable (${(e as Error).name})`;
        log(`Attachment ${i + 1} of mail ${id} not fetchable (${(e as Error).name})`);
      }
    }
    result.push(entry);
  }
  return result;
}

export function attachmentLine(a: Attachment): string {
  const size = Number.isInteger(a.size) ? ` (${Math.max(1, Math.floor((a.size as number) / 1000))} KB)` : "";
  return `- Attachment ${a.name}${size}: ${a.file || a.reason}`;
}

/** A stored mail with its content; metadata only for confidential mails or on request. */
export function mail(id: unknown, options: { metadataOnly?: boolean; forPrompt?: boolean } = {}): Mail | null {
  if (!validMailId(id)) return null;
  for (const p of mailFilesIn(mailFiles.mailbox, `_${id}.json`)) {
    if (fileMailId(p) !== id) continue;
    const m = JSON.parse(readFileSync(p, "utf8")) as Mail;
    if (m.id !== id) continue;
    if (options.metadataOnly || m.confidential === true) {
      const keys = [...METADATA_FIELDS, "mailbox", "confidential"];
      return Object.fromEntries(Object.entries(m).filter(([k]) => keys.includes(k))) as Mail;
    }
    if (!("text" in m)) {
      // older entries stay readable as before
      let content: unknown;
      try {
        content = JSON.parse(readFileSync(contents.file(id), "utf8"));
      } catch {
        return m; // for example after a restore without mail contents
      }
      if (content && typeof content === "object") {
        for (const k of CONTENT_FIELDS) if (k in content) (m as Record<string, unknown>)[k] = (content as Record<string, unknown>)[k];
      }
    }
    return m;
  }
  return null;
}

/** Section for the CEO's block: new mails with text, marked as data. */
export function situation(): string[] {
  const lines: string[] = [];
  for (const id of unread()) {
    const m = mail(id, { forPrompt: true });
    if (!m) continue;
    if (m.confidential === true) {
      lines.push(`### Mail ${m.id}`, "- Confidential mail: content is not shown in the prompt.");
      continue;
    }
    lines.push(`### Mail ${m.id}`, `- To: ${(m.to ?? []).join(", ")} · ${String(m.created_at).slice(0, 16)}`);
    if (!("text" in m)) {
      lines.push(`- From: ${m.from}`, "- Mail content is not available. Do not derive an answer from the metadata.");
      continue;
    }
    lines.push(...(isTest(m.subject) ? [`- ${TEST_NOTE}`] : []), ...((m.attachments ?? []) as Attachment[]).map(attachmentLine),
      ...outside(`From: ${m.from} · Subject: ${m.subject}`, String(m.text ?? "").slice(0, 3000)));
  }
  return lines.length ? lines : ["- none"];
}

/** Addresses and domains that belong to us or to the founder. Replaceable in tests. */
export const ownership = {
  ownAddresses(): string[] {
    const s = sender();
    const g = gmailAccount();
    return [instance.domain, ...(s?.own_senders ?? []), ...(s?.copy_to ? [s.copy_to] : []), ...(g ? [g.address] : [])];
  },
};

/** Senders with no human behind them. */
export const AUTOMATED = /no-?reply|do-?not-?reply|notification|notify|mailer-daemon|postmaster|bounce|newsletter|alerts?@/i;

/** Every stored mail head. */
export function allMails(): Mail[] {
  return mailFilesIn(mailFiles.mailbox, ".json").map((p) => JSON.parse(readFileSync(p, "utf8")) as Mail);
}

/**
 * Arrival days of the mails of the last days that come neither from us nor from the founder; with humansOnly without
 * automated senders and without mails from the given domains.
 */
export function foreignMailDays(days: number, humansOnly = false, withoutDomains: string[] = []): string[] {
  const own = ownership.ownAddresses().map((e) => e.toLowerCase());
  const limit = localDate(addDays(now(), -days));
  return allMails().filter((m) => {
    const from = String(m.from ?? "").toLowerCase();
    const bare = from.replace(/>+$/, "");
    return String(m.created_at).slice(0, 10) >= limit && !own.some((e) => from.includes(e))
      && !(humansOnly && AUTOMATED.test(String(m.from))) && !withoutDomains.some((d) => bare.endsWith("@" + d) || bare.endsWith("." + d));
  }).map((m) => String(m.created_at).slice(0, 10));
}

/** How many mails of the last days come neither from us nor from the founder. */
export const fromOutside = (days: number): number => foreignMailDays(days).length;

/** Arrival time of a mail (Resend delivers UTC). */
export function arrival(m: { created_at?: string | null }): Date {
  return new Date(String(m.created_at).slice(0, 19).replace(" ", "T") + "Z");
}

/** Ids of the mails that arrived after limit, oldest first (units with access to the company mailbox). */
export function mailsSince(limit: Date): string[] {
  return allMails().sort((a, b) => arrival(a).getTime() - arrival(b).getTime())
    .filter((m) => arrival(m) > limit).map((m) => m.id);
}

export const BULK_WAITS_HOURS = 12;

/** Whether one of these mails is worth a block of its own: bulk mail is read along with the next block, or after half a day. */
export function wakes(ids: string[]): boolean {
  if (!ids.length) return false;
  const limit = now().getTime() - BULK_WAITS_HOURS * 3_600_000;
  const waiting = new Set(allMails().filter((m) => m.bulk === true && arrival(m).getTime() > limit).map((m) => m.id));
  return ids.some((id) => !waiting.has(id));
}

export function markRead(ids: string[]): void {
  writeJson(mailFiles.unread, unreadIds().filter((i) => !ids.includes(i)));
}
