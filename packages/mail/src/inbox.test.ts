import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials, fileOps, oauth } from "@avs/core";
import * as confirmation from "./confirmation.js";
import type { FetchedMessage, GmailConnection } from "./gmail.js";
import * as inbox from "./inbox.js";
import * as outreach from "./outreach.js";
import { mailFiles } from "./settings.js";

// The company mailbox without a real interface.

const SENDER = { from: "Robin Example | Example Studio <robin@team.studio.example>", reply_to: "robin@team.studio.example",
  signature: "Regards", allowed_domains: ["team.studio.example"], copy_to: "founder@example.com", receiving_checked: true };
const LIST = { data: [{ id: "m-foreign", to: ["info@elsewhere.example"] }, { id: "m-buyer", to: ["robin@team.studio.example"] }] };
const FULL: Record<string, Record<string, unknown>> = {
  "m-buyer": { id: "m-buyer", from: "buying@buyer.example", to: ["robin@team.studio.example"], subject: "Re: quote revisions",
    created_at: "2031-10-31T10:00:00.000Z", message_id: "<abc@buyer>", text: "Sounds interesting, please call." },
};

export async function rawMail(options: ConstructorParameters<typeof MailComposer>[0]): Promise<Buffer> {
  return new Promise((resolve, reject) => new MailComposer(options).compile().build((e, m) => (e ? reject(e) : resolve(m))));
}

const gmailRaw = (from: string, subject: string, text: string, attachment?: [string, Buffer]) => rawMail({
  from, to: "robin@mail.example", subject, messageId: `<${subject.replaceAll(" ", "")}@customer>`, text,
  attachments: attachment ? [{ filename: attachment[0], content: attachment[1], contentType: "image/png" }] : [],
});

/** Every byte in the folder, to prove nothing confidential was written. */
function everything(folder: string): string {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  return walk(folder).map((p) => readFileSync(p, "latin1")).join("\n");
}

const saved = { files: { ...mailFiles }, network: { ...inbox.mailNetwork }, transport: { ...outreach.transport },
  contents: { ...inbox.contents }, writeJson: fileOps.writeJson };

function setUp() {
  const tmp = mkdtempSync(join(tmpdir(), "avs-inbox-"));
  Object.assign(mailFiles, { sender: join(tmp, "sender.json"), sent: join(tmp, "sent.jsonl"), mailbox: join(tmp, "mailbox"),
    unread: join(tmp, "mail_unread.json"), gmailState: join(tmp, "gmail_state.json"),
    confirmationRules: join(tmp, "confirmation_rules.json") });
  mailFiles.files = join(tmp, "mail_files");
  writeFileSync(mailFiles.sender, JSON.stringify(SENDER));
  const requested: string[] = [];
  const sent: Record<string, unknown>[] = [];
  inbox.mailNetwork.get = async (path) => {
    requested.push(path);
    return path.includes("limit") ? LIST : FULL[path.slice(path.lastIndexOf("/") + 1)];
  };
  inbox.mailNetwork.receiving = () => true;
  outreach.transport.postResend = async (body) => {
    sent.push(JSON.parse(JSON.stringify(body)));
    return "sent-1";
  };
  outreach.transport.resendKey = () => "test";
  return { tmp, requested, sent };
}

function tearDown() {
  Object.assign(mailFiles, saved.files);
  Object.assign(inbox.mailNetwork, saved.network);
  Object.assign(outreach.transport, saved.transport);
  Object.assign(inbox.contents, saved.contents);
  fileOps.writeJson = saved.writeJson;
  vi.restoreAllMocks();
}

const quiet = () => undefined;
const situationText = () => inbox.situation().join("\n");

class FakeImap implements GmailConnection {
  selected: boolean | null = null;
  constructor(public mails: Map<number, Buffer>, public internalDate = new Date(Date.UTC(2031, 10, 13, 20, 10))) {}
  async status() {
    return { uidValidity: 7, uidNext: Math.max(0, ...this.mails.keys()) + 1 };
  }
  async select(readonly: boolean) {
    this.selected = readonly;
    return true;
  }
  async searchFrom(from: number) {
    const uids = [...this.mails.keys()].filter((u) => u >= from);
    return uids.length ? uids : this.mails.size ? [Math.max(...this.mails.keys())] : [];
  }
  async searchGmailId() {
    return [];
  }
  async fetch(uid: number | string): Promise<FetchedMessage[]> {
    const u = Number(uid);
    return [{ gmailId: String(9000 + u), internalDate: this.internalDate, raw: this.mails.get(u)! }];
  }
  async logout() {}
}

/** The same tests run for a mailbox without and with the Gmail mailbox. */
describe.each([["Resend only", false], ["with Gmail", true]])("mailbox (%s)", (_name, withGmail) => {
  let t: ReturnType<typeof setUp>;
  beforeEach(async () => {
    t = setUp();
    if (withGmail) {
      writeFileSync(mailFiles.sender, JSON.stringify({ ...SENDER, gmail: { address: "robin@mail.example",
        from: "Robin | Example Studio <robin@mail.example>" } }));
      const imap = new FakeImap(new Map([[1, await gmailRaw("robin@mail.example", "Probe", "from ourselves")]]));
      inbox.mailNetwork.gmailConnect = async () => imap;
      vi.spyOn(credentials, "get").mockImplementation((n) => (n === "gmail" ? "app pass" : null));
    }
  });
  afterEach(tearDown);

  it("without a Resend key there is nothing to fetch there, and no outage", async () => {
    inbox.mailNetwork.receiving = () => false;
    expect(await inbox.fetchMail(quiet)).toBe(0);
    expect(t.requested).toEqual([]);
  });

  it("only the allowed domain is read and archived", async () => {
    expect(await inbox.fetchMail(quiet)).toBe(1);
    expect(t.requested).not.toContain("/emails/receiving/m-foreign");
    expect(inbox.unread()).toEqual(["m-buyer"]);
    expect(inbox.mail("m-buyer")?.text).toBe("Sounds interesting, please call.");
  });

  it("a confidential old mail does not return embedded content either", async () => {
    await inbox.fetchMail(quiet);
    const path = join(mailFiles.mailbox, readdirSync(mailFiles.mailbox).find((n) => n.endsWith(".json"))!);
    const meta = JSON.parse(readFileSync(path, "utf8"));
    Object.assign(meta, { confidential: true, subject: "FAKESUBJECT", text: "FAKETOKEN", attachments: ["FAKEFILE"] });
    writeFileSync(path, JSON.stringify(meta));
    const result = inbox.mail("m-buyer")!;
    expect(result.confidential).toBe(true);
    for (const field of ["subject", "text", "attachments"]) expect(result).not.toHaveProperty(field);
  });

  it("an opt-out reply is flagged without storing its text in the mailbox", async () => {
    const old = FULL["m-buyer"].text;
    FULL["m-buyer"].text = "No thanks, please remove me.\n\nOn Thu Robin wrote:\n> Hello";
    try {
      await inbox.fetchMail(quiet);
    } finally {
      FULL["m-buyer"].text = old;
    }
    const meta = readFileSync(join(mailFiles.mailbox, readdirSync(mailFiles.mailbox)[0]), "utf8");
    expect(meta).toContain('"opt_out": true');
    expect(meta).not.toContain("remove me");
    expect(outreach.blockedAddresses().has("buying@buyer.example")).toBe(true);
  });

  it("incoming mail does not forward potential case content", async () => {
    await inbox.fetchMail(quiet);
    expect(t.sent).toEqual([]);
  });

  it("a restored state has no mail content but keeps the reply metadata", async () => {
    await inbox.fetchMail(quiet);
    const restore = join(t.tmp, "restore");
    cpSync(mailFiles.mailbox, join(restore, "mailbox"), { recursive: true });
    cpSync(mailFiles.unread, join(restore, "mail_unread.json"));
    const snapshot = readFileSync(join(restore, "mailbox", readdirSync(join(restore, "mailbox"))[0]), "utf8");
    expect(snapshot).not.toContain("Sounds interesting");
    expect(snapshot).not.toContain("quote revisions");
    expect(situationText()).toContain("Sounds interesting");
    const live = { mailbox: mailFiles.mailbox, unread: mailFiles.unread, files: mailFiles.files };
    Object.assign(mailFiles, { mailbox: join(restore, "mailbox"), unread: join(restore, "mail_unread.json") });
    mailFiles.files = join(restore, "mail_files");
    expect(situationText()).toContain("Mail content is not available");
    expect(inbox.mail("m-buyer")?.message_id).toBe("<abc@buyer>");
    expect(outreach.knownSenders().has("buying@buyer.example")).toBe(true);
    Object.assign(mailFiles, live);
    expect(t.sent).toEqual([]);
  });

  it("a content storage failure leaves the mail retrievable on retry", async () => {
    writeFileSync(mailFiles.files, "");
    await expect(inbox.fetchMail(quiet)).rejects.toThrow();
    expect(inbox.mail("m-buyer")).toBeNull();
    expect(inbox.unread()).toEqual([]);
    unlinkSync(mailFiles.files);
    expect(await inbox.fetchMail(quiet)).toBe(1);
    expect(situationText()).toContain("Sounds interesting");
  });

  it("an earlier mail is queued even if the next download fails", async () => {
    const first = LIST.data[1];
    const answers: unknown[] = [{ data: [{ ...first, id: "m-next" }, first] }, FULL["m-buyer"]];
    inbox.mailNetwork.get = async () => {
      const next = answers.shift();
      if (!next) throw new Error("offline");
      return next as Record<string, unknown>;
    };
    await expect(inbox.fetchMail(quiet)).rejects.toThrow("offline");
    expect(inbox.unread()).toEqual(["m-buyer"]);
    expect(situationText()).toContain("Sounds interesting");
  });

  it("a failed unread write recovers locally on retry", async () => {
    const write = fileOps.writeJson;
    fileOps.writeJson = (path, data) => {
      if (path === mailFiles.unread) throw new Error("offline");
      write(path, data);
    };
    await expect(inbox.fetchMail(quiet)).rejects.toThrow("offline");
    fileOps.writeJson = write;
    expect(inbox.unread()).toEqual([]);
    const get = inbox.mailNetwork.get;
    inbox.mailNetwork.get = async () => {
      throw new Error("offline");
    };
    await expect(inbox.fetchMail(quiet)).rejects.toThrow("offline");
    expect(inbox.unread()).toEqual(["m-buyer"]);
    expect(situationText()).toContain("Sounds interesting");
    inbox.markRead(["m-buyer"]);
    inbox.mailNetwork.get = get;
    expect(await inbox.fetchMail(quiet)).toBe(0);
    expect(inbox.unread()).toEqual([]);
  });

  it("an attachment name does not follow a dangling symlink", () => {
    const folder = join(t.tmp, "arrival");
    mkdirSync(folder);
    const foreign = join(t.tmp, "foreign.pdf");
    symlinkSync(foreign, join(folder, "offer.pdf"));
    const goal = inbox.fileName("offer.pdf", folder);
    writeFileSync(goal, "fake case");
    expect(existsSync(foreign)).toBe(false);
    expect(readFileSync(goal, "utf8")).toBe("fake case");
  });

  it("attachments land in the mail folder with safe names and limits", async () => {
    FULL["m-buyer"].attachments = [{ id: "a" }];
    const items = { data: [
      { filename: "../../Quote A.pdf", size: 5, content_type: "application/pdf", download_url: "https://cdn/a" },
      { filename: "Quote A.pdf", size: 5, content_type: "application/pdf", download_url: "https://cdn/b" },
      { filename: "huge.zip", size: inbox.ATTACHMENT_BYTES + 1, download_url: "https://cdn/c" },
      { filename: "lies.txt", size: 1, download_url: "https://cdn/d" },
      { filename: "broken.txt", size: 1, download_url: "https://cdn/e" }] };
    const get = inbox.mailNetwork.get;
    inbox.mailNetwork.get = async (path) => (path.endsWith("/attachments?limit=100") ? items : get(path));
    const loaded: string[] = [];
    inbox.mailNetwork.download = async (url, limit) => {
      loaded.push(url);
      if (url.endsWith("/e")) throw new Error("path_parts");
      return url.endsWith("/d") ? Buffer.alloc(limit + 1, 120) : Buffer.from(url.slice(-1).repeat(5));
    };
    const messages: string[] = [];
    try {
      await inbox.fetchMail((m) => messages.push(m));
    } finally {
      delete FULL["m-buyer"].attachments;
    }
    const folder = join(mailFiles.files, "m-buyer");
    expect(readdirSync(folder).sort()).toEqual(["2-Quote A.pdf", "Quote A.pdf"]);
    expect(readFileSync(join(mailFiles.mailbox, readdirSync(mailFiles.mailbox).find((n) => n.includes("m-buyer"))!), "utf8"))
      .not.toContain("Quote A.pdf");
    expect(messages.join("\n")).not.toContain("broken.txt");
    expect(readFileSync(join(folder, "Quote A.pdf"), "utf8")).toBe("aaaaa");
    expect(loaded).not.toContain("https://cdn/c"); // too large according to Resend: never loaded
    const attachments = inbox.mail("m-buyer")!.attachments as inbox.Attachment[];
    expect(attachments[0].file).toBe(join(folder, "Quote A.pdf"));
    expect(attachments[0].sha256).toBe(createHash("sha256").update(readFileSync(join(folder, "Quote A.pdf"))).digest("hex"));
    expect(attachments[2].reason).toContain("larger than 10 MB");
    expect(attachments[3].reason).toContain("larger than 10 MB"); // Resend gave the wrong size
    expect(attachments[4].reason).toContain("not fetchable");
    const s = situationText();
    expect(s).toContain(`- Attachment Quote A.pdf (1 KB): ${join(folder, "2-Quote A.pdf")}`);
    expect(s).toContain("- Attachment huge.zip (10000 KB): not fetched");
    expect(t.sent).toEqual([]);
  });

  it("a second fetch finds nothing new", async () => {
    await inbox.fetchMail(quiet);
    expect(await inbox.fetchMail(quiet)).toBe(0);
  });

  it("the attachment listing follows the Resend cursor", async () => {
    const path = "/emails/receiving/m-buyer/attachments?limit=100";
    const pages: Record<string, unknown> = {
      [path]: { data: [{ id: "a", filename: "Original.pdf", size: 1, download_url: "https://cdn/a" }], has_more: true },
      [path + "&after=a"]: { data: [{ id: "b", filename: "Revision.pdf", size: 1, download_url: "https://cdn/b" }], has_more: false },
    };
    const calls: string[] = [];
    inbox.mailNetwork.get = async (p) => {
      calls.push(p);
      return pages[p] as Record<string, unknown>;
    };
    inbox.mailNetwork.download = async () => Buffer.from("x");
    const attachments = await inbox.fetchAttachments("m-buyer", quiet);
    expect(attachments.map((a) => a.name)).toEqual(["Original.pdf", "Revision.pdf"]);
    expect(calls).toEqual([path, path + "&after=a"]);
  });

  it("the attachment listing reports a repeated cursor", async () => {
    const page = { data: [{ id: "a" }], has_more: true };
    let count = 0;
    inbox.mailNetwork.get = async () => {
      count++;
      return page;
    };
    const attachments = await inbox.fetchAttachments("m-buyer", quiet);
    expect(attachments[0].reason).toContain("Resend did not list the attachments");
    expect(count).toBe(2);
  });

  it("the attachment folder rejects an unsafe mail id and a symlink", async () => {
    const outside = join(t.tmp, "outside");
    mkdirSync(outside);
    mkdirSync(mailFiles.files);
    symlinkSync(outside, join(mailFiles.files, "m-link"));
    for (const id of ["../outside", "/tmp/outside", "m-link"]) {
      await expect(inbox.fetchAttachments(id, quiet), id).rejects.toThrow();
    }
    expect(readdirSync(outside)).toEqual([]);
  });

  it("sending from another domain is blocked", async () => {
    await expect(outreach.sendRaw({ from: "Other <hello@other.example>", to: ["x@example.com"], subject: "s", text: "t" })).rejects.toThrow();
    expect(t.sent).toEqual([]);
  });

  it("a reply to the sender stays in the thread", async () => {
    await inbox.fetchMail(quiet);
    const [ok, text] = await outreach.ceoMail({ to: "buying@buyer.example", subject: "Re: quote revisions",
      text: "Sure, I will call you tomorrow.", in_reply_to: "m-buyer" });
    expect(ok, text).toBe(true);
    expect((t.sent[t.sent.length - 1].headers as Record<string, string>)["In-Reply-To"]).toBe("<abc@buyer>");
  });
});

describe("the Gmail mailbox next to Resend", () => {
  let t: ReturnType<typeof setUp>;
  let imap: FakeImap;
  const rules = () => mailFiles.confirmationRules;
  const at = new Date(Date.UTC(2031, 10, 14, 5, 0));
  const minutes = (d: Date, n: number) => new Date(d.getTime() + n * 60_000);

  beforeEach(async () => {
    t = setUp();
    writeFileSync(mailFiles.sender, JSON.stringify({ ...SENDER, gmail: { address: "robin@mail.example",
      from: "Robin | Example Studio <robin@mail.example>" } }));
    imap = new FakeImap(new Map([[1, await gmailRaw("robin@mail.example", "Probe", "from ourselves")]]));
    inbox.mailNetwork.gmailConnect = async () => imap;
    vi.spyOn(credentials, "get").mockImplementation((n) => (n === "gmail" ? "app pass" : null));
  });
  afterEach(tearDown);

  /** A connection that finds exactly one message by its Gmail id. */
  class Fetch implements GmailConnection {
    readonly = false;
    constructor(public raw: Buffer, public msgid = "9002", public uids = ["2"], public internalDate = new Date(Date.UTC(2031, 10, 13, 20, 10))) {}
    async status() {
      return { uidValidity: 7, uidNext: 3 };
    }
    async select(readonly: boolean) {
      this.readonly = readonly;
      return true;
    }
    async searchFrom() {
      return [];
    }
    async searchGmailId() {
      return this.uids;
    }
    async fetch() {
      return [{ gmailId: this.msgid, internalDate: this.internalDate, raw: this.raw }];
    }
    async logout() {}
  }

  it("the first fetch only marks the position, then new mail arrives with an attachment", async () => {
    expect(await inbox.gmailFetch(quiet, new Set())).toBe(0);
    imap.mails.set(2, await gmailRaw("Kim <kim@customer.example>", "Question", "What does it cost?", ["motive.png", Buffer.from("PNG")]));
    imap.mails.set(3, await gmailRaw("robin@mail.example", "Self", "own mail"));
    expect(await inbox.gmailFetch(quiet, new Set())).toBe(1);
    expect(imap.selected).toBe(true); // read only: mails stay unread in Gmail
    const m = inbox.mail("gm-9002")!;
    expect([m.mailbox, m.subject, m.to]).toEqual(["gmail", "Question", ["robin@mail.example"]]);
    expect(m.text).toContain("What does it cost?");
    const a = (m.attachments as inbox.Attachment[])[0];
    expect(readFileSync(a.file!, "utf8")).toBe("PNG");
    expect(a.sha256).toBe(createHash("sha256").update("PNG").digest("hex"));
    expect(inbox.unread()).toEqual(["gm-9002"]);
    expect(await inbox.gmailFetch(quiet, new Set(["gm-9002"]))).toBe(0); // nothing twice
  });

  it("a newsletter and a mail server's report wake nobody at once, what may come from a customer does", async () => {
    const list = { "List-Unsubscribe": "<https://news.example/off>" };
    const store = async (id: string, from: string, subject: string, headers: Record<string, string> = {}, replyTo?: string, arrival = new Date()) =>
      inbox.storeGmail(id, await rawMail({ from, to: "robin@mail.example", subject, text: "Text", headers, replyTo }), arrival, "robin@mail.example", quiet);
    await store("gm-201", "News <hi@news.example>", "Ten ideas", list, "team@news.example");
    await store("gm-202", "reports@mailer.example", "Report domain: studio.example Submitter: mailer.example Report-ID: 1");
    expect(inbox.unread()).toEqual(["gm-201", "gm-202"]); // read along with the next block
    expect(inbox.wakes(inbox.unread())).toBe(false);
    await store("gm-203", "kim@customer.example", "Question");
    await store("gm-204", "kim@customer.example", "Question to the group", { ...list, "List-Post": "<mailto:hello@studio.example>" });
    await store("gm-205", "forms@forms.example", "New message", list, "kim@customer.example");
    await store("gm-206", "shop@shop.example", "Please confirm your account", list);
    for (const id of ["gm-203", "gm-204", "gm-205", "gm-206"]) expect([id, inbox.wakes([id])]).toEqual([id, true]);
    expect(inbox.wakes([])).toBe(false);
    await store("gm-207", "hi@news.example", "Old ideas", list, undefined, minutes(new Date(), -13 * 60));
    expect(inbox.wakes(["gm-207"])).toBe(true); // nothing lies unread for long
  });

  it("an ambiguous sender is kept confidential on a match", async () => {
    const now = new Date();
    confirmation.register(rules(), "verify@example.com", "robin@mail.example", minutes(now, -1), minutes(now, 5));
    const raw = await gmailRaw("other@example.com", "FAKESUBJECT", "FAKETOKEN");
    const mails = [Buffer.from(raw.toString("latin1").replace("From: other@example.com", "From: other@example.com\r\nFrom: verify@example.com"), "latin1"),
      Buffer.from(raw.toString("latin1").replace("From: other@example.com", "From: other@example.com, verify@example.com"), "latin1")];
    for (const [i, m] of mails.entries()) {
      const id = `gm-${9101 + i}`;
      await inbox.storeGmail(id, m, now, "robin@mail.example", quiet);
      expect(inbox.mail(id, { metadataOnly: true })?.confidential).toBe(true);
      expect(existsSync(inbox.contents.file(id))).toBe(false);
    }
    expect(situationText()).not.toContain("FAKETOKEN");
  });

  it("a request registers before a synthetic mail in the mailbox", async () => {
    const raw = await gmailRaw("verify@example.com", "FAKESUBJECT", "https://example.com/?token=FAKETOKEN");
    const connection = new Fetch(raw);
    const ok = await confirmation.requestDialog(rules(), "verify@example.com", "robin@mail.example", "dialog-123", "example.com",
      600, async () => {
        connection.internalDate = new Date();
        await inbox.storeGmail("gm-9002", raw, connection.internalDate, "robin@mail.example", quiet);
        expect(await inbox.fetchConfirmation(connection, "gm-9002", "robin@mail.example", "verify@example.com", "example.com",
          "dialog-123")).toBeNull();
        return true;
      });
    expect(ok).toBe(true);
    connection.internalDate = new Date();
    expect(await inbox.fetchConfirmation(connection, "gm-9002", "robin@mail.example", "verify@example.com", "example.com",
      "dialog-123")).toBe("https://example.com/?token=FAKETOKEN");
    expect(inbox.mail("gm-9002", { metadataOnly: true })?.confidential).toBe(true);
    expect(existsSync(inbox.contents.file("gm-9002"))).toBe(false);
    expect(situationText()).not.toContain("FAKETOKEN");
  });

  it("a late dialog mail stays out of files and prompt", async () => {
    confirmation.registerDialog(rules(), "verify@example.com", "robin@mail.example", "dialog-123", "example.com", 60);
    const rule = JSON.parse(readFileSync(rules(), "utf8"))[0];
    const late = minutes(new Date(rule.until), 2 * 24 * 60);
    const raw = await gmailRaw("verify@example.com", "FAKESUBJECT", "FAKETOKEN", ["FAKEFILE", Buffer.from("FAKEATTACHMENT")]);
    await inbox.storeGmail("gm-9002", raw, late, "robin@mail.example", quiet);
    expect(inbox.mail("gm-9002", { metadataOnly: true })?.confidential).toBe(true);
    expect(existsSync(inbox.contents.file("gm-9002"))).toBe(false);
    const all = everything(t.tmp);
    for (const secret of ["FAKESUBJECT", "FAKETOKEN", "FAKEFILE", "FAKEATTACHMENT"]) {
      expect(all).not.toContain(secret);
      expect(situationText()).not.toContain(secret);
    }
  });

  it("a registered confirmation is marked confidential before delivery", async () => {
    writeFileSync(rules(), JSON.stringify([{ sender: "verify@example.com", recipient: "robin@mail.example",
      start: minutes(at, -5).toISOString(), until: minutes(at, 5).toISOString() }]));
    await inbox.storeGmail("gm-111", await gmailRaw("verify@example.com", "FAKESUBJECT", "FAKETOKEN"), at, "robin@mail.example", quiet);
    await inbox.storeGmail("gm-112", await gmailRaw("other@example.com", "Normal", "normal content"), at, "robin@mail.example", quiet);
    expect(inbox.mail("gm-111", { metadataOnly: true })?.confidential).toBe(true);
    const s = situationText();
    expect(s).not.toContain("FAKETOKEN");
    expect(s).not.toContain("FAKESUBJECT");
    expect(s).toContain("normal content");
  });

  it("a registered confirmation stays out of the prompt on Gmail arrival", async () => {
    confirmation.register(rules(), "verify@example.com", "robin@mail.example", minutes(at, -1), minutes(at, 5));
    await inbox.storeGmail("gm-114", await gmailRaw("verify@example.com", "FAKESUBJECT", "FAKETOKEN"), at, "robin@mail.example", quiet);
    expect(inbox.mail("gm-114", { metadataOnly: true })?.confidential).toBe(true);
    expect(situationText()).not.toContain("FAKETOKEN");
    expect(situationText()).not.toContain("FAKESUBJECT");
  });

  it("a confidential Gmail arrival writes no content or attachments", async () => {
    confirmation.register(rules(), "verify@example.com", "robin@mail.example", minutes(at, -1), minutes(at, 5));
    const raw = await gmailRaw("FAKENAME <verify@example.com>", "FAKESUBJECT", "FAKETOKEN", ["FAKEFILE.png", Buffer.from("FAKEATTACHMENT")]);
    const logs: string[] = [];
    await inbox.storeGmail("gm-115", raw, at, "robin@mail.example", (m) => logs.push(m));
    expect(inbox.mail("gm-115", { metadataOnly: true })?.confidential).toBe(true);
    expect(inbox.unread()).toEqual(["gm-115"]);
    expect(existsSync(inbox.contents.file("gm-115"))).toBe(false);
    expect(existsSync(inbox.mailFolder("gm-115"))).toBe(false);
    const all = everything(t.tmp);
    for (const secret of ["FAKENAME", "FAKESUBJECT", "FAKETOKEN", "FAKEFILE", "FAKEATTACHMENT"]) {
      expect(all).not.toContain(secret);
      expect(logs.join("\n")).not.toContain(secret);
    }
  });

  it("a confidential mail stays in the Gmail mailbox, which is opened read only", async () => {
    const arrival = new Date(Date.UTC(2031, 10, 13, 20, 10));
    confirmation.register(rules(), "verify@example.com", "robin@mail.example", minutes(arrival, -1), minutes(arrival, 5));
    expect(await inbox.gmailFetch(quiet, new Set())).toBe(0);
    const raw = await gmailRaw("verify@example.com", "Fake", "FAKETOKEN");
    imap.mails.set(2, raw);
    expect(await inbox.gmailFetch(quiet, new Set())).toBe(1);
    expect(imap.selected).toBe(true);
    expect(imap.mails.get(2)).toEqual(raw);
    expect(inbox.mail("gm-9002", { metadataOnly: true })?.confidential).toBe(true);
    expect(existsSync(inbox.contents.file("gm-9002"))).toBe(false);
  });

  it("a confidential fetch is bound to the mail and the rule", async () => {
    const arrival = new Date(Date.UTC(2031, 10, 13, 20, 10));
    confirmation.register(rules(), "verify@example.com", "robin@mail.example", minutes(arrival, -1), minutes(arrival, 5));
    const raw = await gmailRaw("verify@example.com", "Fake", "https://example.com/verify?token=FAKETOKEN");
    await inbox.storeGmail("gm-9002", raw, arrival, "robin@mail.example", quiet);
    const c = new Fetch(raw);
    const args = ["gm-9002", "robin@mail.example", "verify@example.com", "example.com"] as const;
    const url = "https://example.com/verify?token=FAKETOKEN";
    expect(await inbox.fetchConfirmation(c, ...args)).toBe(url);
    expect(c.readonly).toBe(true);
    c.msgid = "9003";
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    c.msgid = "9002";
    c.uids = ["2", "3"];
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    c.uids = ["2"];
    expect(await inbox.fetchConfirmation(c, "gm-9002", "robin@mail.example", "other@example.com", "example.com")).toBeNull();
    expect(await inbox.fetchConfirmation(c, "gm-9002", "robin@mail.example", "verify@example.com", "evil.example")).toBeNull();
    c.raw = await gmailRaw("other@example.com", "Fake", "https://example.com/?token=FAKETOKEN");
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    c.raw = Buffer.from(raw.toString("latin1").replace("From: verify@example.com", "From: verify@example.com\r\nFrom: other@example.com"), "latin1");
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    const link = '<a href="https://example.com/verify?token=FAKETOKEN">Confirm</a>';
    c.raw = await rawMail({ from: "verify@example.com", html: link });
    expect(await inbox.fetchConfirmation(c, ...args)).toBe(url);
    c.raw = await rawMail({ from: "verify@example.com", text: "Please use the button in the HTML version.", html: link });
    expect(await inbox.fetchConfirmation(c, ...args)).toBe(url);
    c.raw = await rawMail({ from: "verify@example.com", text: "https://evil.example/verify", html: link });
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    c.raw = await rawMail({ from: "verify@example.com", text: url, html: '<a href="https://evil.example/verify">Click</a>' });
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    c.raw = await rawMail({ from: "verify@example.com", text: url, html: `<a href="${url}">Click</a>` });
    expect(await inbox.fetchConfirmation(c, ...args)).toBe(url);
    c.raw = raw;
    c.fetch = async () => {
      throw new Error("FAKETOKEN");
    };
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    expect(everything(t.tmp)).not.toContain("FAKETOKEN");
  });

  it("a fetch with a dialog requires a matching registration", async () => {
    confirmation.registerDialog(rules(), "verify@example.com", "robin@mail.example", "dialog-123", "example.com", 600);
    const now = new Date();
    const raw = await gmailRaw("verify@example.com", "Fake", "https://example.com/verify?token=FAKETOKEN");
    await inbox.storeGmail("gm-9002", raw, now, "robin@mail.example", quiet);
    const c = new Fetch(raw, "9002", ["2"], now);
    const args = ["gm-9002", "robin@mail.example", "verify@example.com", "example.com"] as const;
    expect(await inbox.fetchConfirmation(c, ...args)).toBeNull();
    expect(await inbox.fetchConfirmation(c, ...args, "dialog-999")).toBeNull();
    expect(await inbox.fetchConfirmation(c, ...args, "dialog-123")).toBe("https://example.com/verify?token=FAKETOKEN");
    expect(await inbox.fetchConfirmation(c, ...args, "dialog-123")).toBeNull();
    expect(confirmation.confidential(rules(), "verify@example.com", "robin@mail.example", now)).toBe(true);
  });

  it("an aborted dialog gives no link", async () => {
    confirmation.registerDialog(rules(), "verify@example.com", "robin@mail.example", "dialog-123", "example.com", 600);
    const now = new Date();
    const raw = await gmailRaw("verify@example.com", "Fake", "https://example.com/verify?token=FAKETOKEN");
    confirmation.abortDialog(rules(), "dialog-123");
    await inbox.storeGmail("gm-9002", raw, now, "robin@mail.example", quiet);
    expect(inbox.mail("gm-9002", { metadataOnly: true })?.confidential).toBe(true);
    expect(existsSync(inbox.contents.file("gm-9002"))).toBe(false);
    const c = new Fetch(raw, "9002", ["2"], now);
    expect(await inbox.fetchConfirmation(c, "gm-9002", "robin@mail.example", "verify@example.com", "example.com", "dialog-123")).toBeNull();
    expect(everything(t.tmp)).not.toContain("FAKETOKEN");
  });

  it("an abort on a confidential arrival writes no mail content", async () => {
    confirmation.register(rules(), "verify@example.com", "robin@mail.example", minutes(at, -1), minutes(at, 5));
    const raw = await gmailRaw("verify@example.com", "Fake", "FAKETOKEN", ["file.png", Buffer.from("FAKEATTACHMENT")]);
    fileOps.writeJson = () => {
      throw new Error("fake abort");
    };
    await expect(inbox.storeGmail("gm-116", raw, at, "robin@mail.example", quiet)).rejects.toThrow("fake abort");
    fileOps.writeJson = saved.writeJson;
    const all = everything(t.tmp);
    expect(all).not.toContain("FAKETOKEN");
    expect(all).not.toContain("FAKEATTACHMENT");
    expect(existsSync(join(mailFiles.mailbox, "2031-11-14T05-00-00_gm-116.json"))).toBe(false);
  });

  it("invalid confirmation rules prevent the delivery", async () => {
    writeFileSync(rules(), "not a valid JSON file");
    await expect(inbox.storeGmail("gm-113", await gmailRaw("verify@example.com", "Fake", "FAKETOKEN"), new Date(),
      "robin@mail.example", quiet)).rejects.toThrow();
    expect(existsSync(mailFiles.mailbox)).toBe(false);
  });

  it("a reply to a Gmail mail goes out over Gmail, not Resend", async () => {
    await inbox.gmailFetch(quiet, new Set());
    imap.mails.set(2, await gmailRaw("kim@customer.example", "Question", "What does it cost?"));
    await inbox.gmailFetch(quiet, new Set());
    const smtp: unknown[] = [];
    outreach.transport.smtp = async (message, address, password) => {
      smtp.push(["login", address, password], message);
      return message.messageId;
    };
    const [ok, text] = await outreach.ceoMail({ to: "kim@customer.example", subject: "Re: Question", text: "49 €.", in_reply_to: "gm-9002" });
    expect(ok, text).toBe(true);
    expect(text).toContain("via robin@mail.example");
    expect(t.sent).toEqual([]); // nothing through Resend
    expect(smtp[0]).toEqual(["login", "robin@mail.example", { password: "apppass" }]);
    const message = smtp[1] as outreach.SmtpMessage;
    expect(message.from).toContain("robin@mail.example");
    expect(message.headers["In-Reply-To"]).toBe("<Question@customer>");
    expect(JSON.parse(readFileSync(mailFiles.sent, "utf8").trim().split("\n").pop()!)).toHaveProperty("gmail_id");
  });

  it("a notice to the founder goes from the mailbox's own address to itself, and the inbox never takes it for a customer's mail", async () => {
    const s = JSON.parse(readFileSync(mailFiles.sender, "utf8")) as { gmail: object };
    writeFileSync(mailFiles.sender, JSON.stringify({ ...s, gmail: { ...s.gmail, from: "Studio <hello@alias.example>" } }));
    const out: outreach.SmtpMessage[] = [];
    outreach.transport.smtp = async (message) => {
      out.push(message);
      return message.messageId;
    };
    await outreach.noticeToSelf("Lena:\nSending mails", "Please look.");
    expect(out[0]).toMatchObject({ from: "tpng <robin@mail.example>", to: "robin@mail.example", subject: "Lena: Sending mails" });
    expect(await inbox.storeGmail("gm-1", await gmailRaw(out[0].from, out[0].subject, out[0].text), new Date(), "robin@mail.example", quiet)).toBe(false);
  });

  it("after the sign-in with Google the mailbox is reached with a token, also when sender.json names none", async () => {
    writeFileSync(mailFiles.sender, JSON.stringify(SENDER));
    vi.spyOn(oauth, "account").mockReturnValue({ address: "team@mail.example", ended: false });
    vi.spyOn(oauth, "access").mockResolvedValue({ account: "team@mail.example", token: "fresh-token" });
    const logins: unknown[] = [];
    inbox.mailNetwork.gmailConnect = async (address, auth) => {
      logins.push([address, auth]);
      return imap;
    };
    await inbox.gmailFetch(quiet, new Set());
    expect(logins).toEqual([["team@mail.example", { accessToken: "fresh-token" }]]);
    const smtp: unknown[] = [];
    outreach.transport.smtp = async (message, address, auth) => {
      smtp.push([address, auth]);
      return message.messageId;
    };
    await outreach.sending.sendGmail({ from: "", to: ["kim@customer.example"], subject: "Hello", text: "Hi" }, []);
    expect(smtp).toEqual([["team@mail.example", { accessToken: "fresh-token" }]]);
    // when Google ends the sign-in, the app password no longer stands in for another address
    vi.spyOn(oauth, "account").mockReturnValue({ address: "team@mail.example", ended: true });
    expect(await inbox.gmailSignIn()).toBeNull();
  });

  it("a mailbox signed in with Microsoft is read and sent through Microsoft's servers", async () => {
    vi.spyOn(oauth, "account").mockImplementation((p) => (p === "microsoft" ? { address: "shop@outlook.example", ended: false } : null));
    const access = vi.spyOn(oauth, "access").mockResolvedValue({ account: "shop@outlook.example", token: "ms-token" });
    const logins: unknown[] = [];
    inbox.mailNetwork.gmailConnect = async (address, auth, host) => {
      logins.push([address, auth, host]);
      return imap;
    };
    await inbox.gmailFetch(quiet, new Set());
    expect(logins).toEqual([["shop@outlook.example", { accessToken: "ms-token" }, "outlook.office365.com"]]);
    expect(access).toHaveBeenCalledWith("microsoft");
    const smtp: unknown[] = [];
    outreach.transport.smtp = async (message, address, _auth, host) => {
      smtp.push([address, host, message.from]);
      return message.messageId;
    };
    await outreach.sending.sendGmail({ from: "", to: ["kim@customer.example"], subject: "Hello", text: "Hi" }, []);
    expect(smtp).toEqual([["shop@outlook.example", "smtp.office365.com", "shop@outlook.example"]]);
  });
});
