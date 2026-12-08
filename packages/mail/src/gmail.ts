import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { getAddresses } from "./addresses.js";

/** One message as fetched from the Gmail mailbox: Gmail's own id, its arrival and the raw message. */
export interface FetchedMessage {
  gmailId: string;
  internalDate: Date;
  raw: Buffer;
}

/**
 * The few IMAP operations the shell needs, read only. The service implements them with imapflow; tests use fakes.
 */
export interface GmailConnection {
  status(): Promise<{ uidValidity: number; uidNext: number }>;
  /** Opens INBOX; true if that worked. */
  select(readonly: boolean): Promise<boolean>;
  /** UIDs from uid on; like Gmail, "n:*" always names at least the last mail. */
  searchFrom(uid: number): Promise<number[]>;
  /** UIDs of the message with this Gmail id. */
  searchGmailId(gmailId: string): Promise<string[]>;
  fetch(uid: number | string): Promise<FetchedMessage[]>;
  logout(): Promise<void>;
}

/** How the shell signs in to the mailbox: with a token from the sign-in with Google, or with the older app password. */
export type GmailAuth = { accessToken: string } | { password: string };

/** Connects to the mailbox: Gmail's, or another provider's IMAP host (Microsoft's) when the founder signed in there. */
export async function connectGmail(address: string, auth: GmailAuth, host = "imap.gmail.com"): Promise<GmailConnection> {
  const client = new ImapFlow({ host, port: 993, secure: true,
    auth: "accessToken" in auth ? { user: address, accessToken: auth.accessToken } : { user: address, pass: auth.password },
    logger: false, socketTimeout: 30_000 });
  await client.connect();
  return {
    async status() {
      const s = await client.status("INBOX", { uidValidity: true, uidNext: true });
      if (!s) throw new Error("INBOX status not readable");
      return { uidValidity: Number(s.uidValidity), uidNext: Number(s.uidNext) };
    },
    async select(readonly) {
      try {
        await client.mailboxOpen("INBOX", { readOnly: readonly });
        return true;
      } catch {
        return false;
      }
    },
    async searchFrom(uid) {
      const found = await client.search({ uid: `${uid}:*` }, { uid: true });
      return found ? found.map(Number) : [];
    },
    async searchGmailId(gmailId) {
      const found = await client.search({ emailId: gmailId }, { uid: true });
      return found ? found.map(String) : [];
    },
    async fetch(uid) {
      const m = await client.fetchOne(String(uid), { source: true, internalDate: true, emailId: true }, { uid: true });
      if (!m || !m.source) return [];
      // a mailbox without Gmail's message ids (Microsoft's) is known by the message's UID
      return [{ gmailId: m.emailId ? String(m.emailId) : `u${String(uid)}`, internalDate: new Date(m.internalDate ?? Date.now()), raw: m.source }];
    },
    async logout() {
      await client.logout();
    },
  };
}

export interface ParsedMail {
  /** Every From header, as written. */
  fromHeaders: string[];
  /** The (first) From header, decoded. */
  from: string;
  to: string[];
  cc: string[];
  replyTo: string[];
  messageId: string | null;
  subject: string;
  /** The header values by lower-case name. */
  headers: Record<string, string>;
  plain?: string;
  html?: string;
  attachments: { filename?: string; contentType: string; content: Buffer }[];
}

/** The parts of a raw message the shell reads. */
export async function parseMail(raw: Buffer): Promise<ParsedMail> {
  const m = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  const header = (key: string) => m.headerLines.filter((h) => h.key === key).map((h) => h.line.slice(h.line.indexOf(":") + 1).trim());
  const addresses = (key: string) => header(key).flatMap((v) => getAddresses(v).map(([, a]) => a)).filter(Boolean);
  const fromHeaders = header("from");
  const decodedFrom = m.from && !Array.isArray(m.from) ? m.from.text : "";
  return {
    fromHeaders,
    from: fromHeaders.length === 1 && decodedFrom ? decodedFrom : (fromHeaders[0] ?? ""),
    to: addresses("to"),
    cc: addresses("cc"),
    replyTo: addresses("reply-to"),
    messageId: m.messageId ?? null,
    subject: m.subject ?? "",
    headers: Object.fromEntries(m.headerLines.map((h) => [h.key, h.line.slice(h.line.indexOf(":") + 1).trim()])),
    plain: m.text ? m.text : undefined,
    html: typeof m.html === "string" && m.html ? m.html : undefined,
    attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
  };
}

/** Text of an HTML body for people and prompts: without scripts, styles and tags. */
export function htmlText(html: string, unescape: (s: string) => string): string {
  return unescape(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " "));
}
