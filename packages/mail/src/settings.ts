import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { folder, paths } from "@avs/core";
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
  return r.success ? r.data : (data as SenderConfig);
}

/** What the mail module asks the rest of the shell; the service fills it in. */
export const mailHooks = {
  /** A question to a model without company knowledge (the outside view); null if it did not happen. */
  question: async (_prompt: string, _blockMinutes: number): Promise<string | null> => null,
  /** The names of the AI staff: mails go out under the founder's name, never under theirs. */
  persons: (): string[] => [],
  studio: (): string => "",
};
