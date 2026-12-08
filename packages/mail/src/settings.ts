import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { folder, oauth, paths } from "@avs/core";
import { senderConfig, type SenderConfig } from "@avs/shared";

/** Where the mail module keeps its files; tests point them at a temporary folder. */
export const mailFiles = {
  /** The founder's sender: name, postal address, mailboxes. Personal, not part of the company. */
  sender: join(paths.personal, "sender.json"),
  sent: join(paths.state, "mails_sent.jsonl"),
  /** Every invitation check with its verdict, including the rejected ones. */
  invitations: join(paths.state, "invitations.jsonl"),
  /** One file per received mail (metadata only). */
  mailbox: join(paths.state, "mailbox"),
  /** Mails the CEO has not seen yet. */
  unread: join(paths.state, "mail_unread.json"),
  /** Up to which IMAP UID the Gmail mailbox has been fetched. */
  gmailState: join(paths.state, "gmail_state.json"),
  confirmationRules: join(paths.state, "confirmation_rules.json"),
  /** Attachments per mail and the mail contents; not in git, not in the backup. */
  get files(): string {
    return mailFilesFolder ?? folder("mail_files");
  },
  set files(v: string) {
    mailFilesFolder = v;
  },
};
let mailFilesFolder: string | undefined;

export function sender(): SenderConfig | null {
  if (!existsSync(mailFiles.sender)) return null;
  const data = JSON.parse(readFileSync(mailFiles.sender, "utf8"));
  const r = senderConfig.safeParse(data);
  const s = r.success ? r.data : (data as SenderConfig);
  const signed = signedInMailbox()?.address;
  // the mailbox the founder signed in to in HQ is the company's own; its sender name stays when it is the same one
  if (signed && signed !== s.gmail?.address?.toLowerCase()) s.gmail = { address: signed };
  return s;
}

/** The providers whose sign-in brings a mailbox, and where it is reached over IMAP and SMTP. */
export const MAILBOX_HOSTS: Record<string, { imap: string; smtp: string }> = {
  google: { imap: "imap.gmail.com", smtp: "smtp.gmail.com" },
  microsoft: { imap: "outlook.office365.com", smtp: "smtp.office365.com" },
};

/** The mailbox the founder connected by signing in (with Google or Microsoft), or null. */
export function signedInMailbox(): { provider: string; address: string } | null {
  for (const provider of Object.keys(MAILBOX_HOSTS)) {
    const a = oauth.account(provider);
    if (a && !a.ended && a.address) return { provider, address: a.address };
  }
  return null;
}

/** The Gmail address the founder connected through the sign-in with Google, or null. */
export function signedInGmail(): string | null {
  const a = oauth.account("google");
  return a && !a.ended && a.address ? a.address : null;
}

/** What the mail module asks the rest of the shell; the service fills it in. */
export const mailHooks = {
  /** A question to a model without company knowledge (the outside view); null if it did not happen. */
  question: async (_prompt: string, _blockMinutes: number): Promise<string | null> => null,
  /** The names of the AI staff: mails go out under the founder's name, never under theirs. */
  persons: (): string[] => [],
  studio: (): string => "",
  /** Is this incoming mail the founder's answer to a notice? It is dealt with there and never stored. */
  founderAnswer: async (_m: { from: string; subject: string; text: string; headers: Record<string, string> }): Promise<boolean> => false,
};
