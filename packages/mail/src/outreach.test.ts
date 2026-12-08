import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as inbox from "./inbox.js";
import * as outreach from "./outreach.js";
import { mailFiles, mailHooks } from "./settings.js";

// Mail from the studio address without real sending.

export const SENDER = {
  from: "Robin | Example Studio <robin@team.studio.example>", reply_to: "robin@team.studio.example",
  signature: "Robin · Imprint: studio.example", allowed_domains: ["team.studio.example"], receiving_checked: true,
  signature_first_contact: "Best regards\nExample Studio · 1 Example Street, 12345 Sampletown\nWhy you are getting this: {cause}\n"
    + "Not interested? Just reply \"no\" (to robin@team.studio.example).",
  gmail: { address: "robin@mail.example", from: "Robin | Example Studio <robin@mail.example>" },
};

const savedFiles = { ...mailFiles };
const savedHooks = { ...mailHooks };
const savedSending = { ...outreach.sending };
const savedContents = { ...inbox.contents };

describe("mail from the studio address", () => {
  let tmp: string;
  let sent: Record<string, unknown>[];
  let questions: string[];
  let verdict: string | null;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "avs-mail-"));
    Object.assign(mailFiles, { sender: join(tmp, "sender.json"), sent: join(tmp, "sent.jsonl"),
      invitations: join(tmp, "invitations.jsonl"), mailbox: join(tmp, "mailbox") });
    mailFiles.files = join(tmp, "mail_files");
    writeFileSync(mailFiles.sender, JSON.stringify(SENDER));
    verdict = "The editorial team invites this.\nYES";
    questions = [];
    mailHooks.question = async (prompt) => {
      questions.push(prompt);
      return verdict;
    };
    mailHooks.persons = () => [];
    mailHooks.studio = () => "";
    mkdirSync(mailFiles.mailbox);
    writeFileSync(join(mailFiles.mailbox, "x1_m1.json"), JSON.stringify({ id: "m1", from: "Purchasing Mueller <buying@mueller.example>",
      message_id: "<m1@mueller>", text: "Interested" }));
    sent = [];
    outreach.sending.sendRaw = async (body) => {
      sent.push({ ...body });
      return "resend-1";
    };
    outreach.sending.sendGmail = async (body) => {
      sent.push({ ...body, via: "gmail" });
      return "<g1@mail.example>";
    };
    outreach.outreachSettings.firstContactPause = null;
  });

  afterEach(() => {
    Object.assign(mailFiles, savedFiles);
    Object.assign(mailHooks, savedHooks);
    Object.assign(outreach.sending, savedSending);
    Object.assign(inbox.contents, savedContents);
  });

  const mail = (to = "buying@mueller.example", reply: string | null = null): outreach.OutgoingMail =>
    ({ to, subject: "Re: quotes", text: "Happy to show you.", in_reply_to: reply });
  const file = (id: string, name: string, content: Buffer | string = "Result") => {
    mkdirSync(join(mailFiles.files, id), { recursive: true });
    const p = join(mailFiles.files, id, name);
    writeFileSync(p, content);
    return p;
  };
  const lastSent = () => JSON.parse(readFileSync(mailFiles.sent, "utf8").trim().split("\n").pop()!);
  const first = (to = "hello@appmaker.com", country = "US", source = "https://appmaker.com/contact"): outreach.OutgoingMail =>
    ({ ...mail(to), subject: "Your App Store screenshots",
      first_contact: { country, source, reason: "Your app launched this week without screenshots." } });
  const invited = (to = "editors@tradepaper.de", url = "https://www.tradepaper.de/join/"): outreach.OutgoingMail =>
    ({ ...mail(to), invitation: { url, passage: "We welcome expert articles." } });

  it("AI staff does not sign under the founder's name", async () => {
    const names = ["Lena", "Jonas"];
    expect(outreach.withoutSignature("Thanks for your help,\nLena\nExample Studio\n", names, "Example Studio")).toBe("Thanks for your help,");
    // German greeting and signature: mails to German recipients end this way
    expect(outreach.withoutSignature("Viele Grüße\n\nLena – Example Studio", names, "Example Studio")).toBe("Viele Grüße");
    expect(outreach.withoutSignature("Lena said yes to the plan.", names, "Example Studio")).toBe("Lena said yes to the plan.");
    mailHooks.persons = () => names;
    mailHooks.studio = () => "Example Studio";
    const [ok, text] = await outreach.ceoMail({ ...mail("buying@mueller.example", "m1"), text: "Thanks!\n\nBest,\nLena\nExample Studio" });
    expect(ok, text).toBe(true);
    expect(sent[0].text).toBe("Thanks!\n\nBest,\n\n" + SENDER.signature);
  });

  it("a reply to someone who wrote goes out in the thread with the signature", async () => {
    const [ok, text] = await outreach.ceoMail(mail(undefined, "m1"));
    expect(ok, text).toBe(true);
    expect((sent[0].headers as Record<string, string>)["In-Reply-To"]).toBe("<m1@mueller>");
    expect(String(sent[0].text).endsWith(SENDER.signature)).toBe(true);
    expect(outreach.sentToday()).toBe(1);
  });

  it("a plain reply rejects a wrong sender, an unknown mail and a subject with an approval code", async () => {
    writeFileSync(join(mailFiles.mailbox, "x2_m2.json"), JSON.stringify({ id: "m2", from: "other@company.example", message_id: "<m2@c>" }));
    for (const m of [mail("other@company.example", "m1"), mail(undefined, "missing"), { ...mail(undefined, "m1"), subject: "Re: [f3-0123456789abcdef]" }]) {
      const [ok, text] = await outreach.ceoMail(m);
      expect(ok, text).toBe(false);
    }
    expect(sent).toEqual([]);
    expect(existsSync(mailFiles.sent)).toBe(false);
  });

  it("a reply does not read stored mail contents", async () => {
    const original = join(mailFiles.mailbox, "x1_m1.json");
    const meta = JSON.parse(readFileSync(original, "utf8"));
    delete meta.text;
    writeFileSync(original, JSON.stringify(meta));
    const f = file("m1", "Comparison.pdf");
    inbox.contents.file = () => {
      throw new Error("mail content read");
    };
    const [ok, text] = await outreach.ceoMail({ ...mail(undefined, "m1"), attachments: [f] });
    expect(ok, text).toBe(true);
    expect((sent[0].headers as Record<string, string>)["In-Reply-To"]).toBe("<m1@mueller>");
  });

  it("the reply lookup requires the exact mail id", async () => {
    unlinkSync(join(mailFiles.mailbox, "x1_m1.json"));
    writeFileSync(join(mailFiles.mailbox, "x1_other_m1.json"), JSON.stringify({ id: "other_m1", from: "buying@mueller.example",
      message_id: "<other@mueller>" }));
    const [ok, text] = await outreach.ceoMail(mail(undefined, "m1"));
    expect(ok, text).toBe(false);
    expect(sent).toEqual([]);
  });

  it("a file goes back only to the sender, from that mail's folder", async () => {
    writeFileSync(join(mailFiles.mailbox, "x2_m2.json"), JSON.stringify({ id: "m2", from: "other@company.example",
      message_id: "<m2@c>", text: "Also interested" }));
    const result = file("m1", "Comparison.pdf");
    const foreign = file("m2", "Offer.pdf");
    symlinkSync(foreign, join(dirname(result), "Detour.pdf"));
    const m = { ...mail(undefined, "m1"), attachments: [result] };
    const wrong: [outreach.OutgoingMail, string][] = [
      [{ ...m, in_reply_to: null }, "only in a reply"],
      [{ ...m, to: "other@company.example" }, "only to the sender of mail m1"],
      [{ ...m, attachments: [foreign] }, "not in the folder of this mail"],
      [{ ...m, attachments: [join(dirname(result), "Detour.pdf")] }, "not in the folder"],
      [{ ...m, attachments: [`${dirname(result)}/../m2/Offer.pdf`] }, "not in the folder"],
      [{ ...m, attachments: Array(6).fill(result) }, "At most 5"],
      [{ ...m, attachments: [file("m1", "big.bin", Buffer.alloc(10_000_001, 120))] }, "larger than 10 MB"],
    ];
    for (const [w, cause] of wrong) {
      const [ok, text] = await outreach.ceoMail(w);
      expect(ok).toBe(false);
      expect(text).toContain(cause);
    }
    expect(sent).toEqual([]);
    const [ok, text] = await outreach.ceoMail(m);
    expect(ok, text).toBe(true);
    expect(text).toContain("with 1 attachment");
    expect(sent[0].attachments).toEqual([{ filename: "Comparison.pdf", content: Buffer.from("Result").toString("base64") }]);
    expect((sent[0].headers as Record<string, string>)["In-Reply-To"]).toBe("<m1@mueller>");
    expect([lastSent().in_reply_to, lastSent().attachment_count]).toEqual(["m1", 1]);
  });

  it("the content of a reply stays out of the sent log and the feedback", async () => {
    const f = file("m1", "FILENAME-FAKEMARKER.pdf");
    const m = { ...mail(undefined, "m1"), subject: "SUBJECT-FAKEMARKER", text: "TEXT-FAKEMARKER", attachments: [f] };
    const [ok, text] = await outreach.ceoMail(m);
    expect(ok, text).toBe(true);
    expect(sent[0].subject).toBe(m.subject);
    expect((sent[0].attachments as { filename: string }[])[0].filename).toBe(basename(f));
    const proof = lastSent();
    expect([proof.in_reply_to, proof.resend_id, proof.attachment_count]).toEqual(["m1", "resend-1", 1]);
    expect(readFileSync(mailFiles.sent, "utf8") + text).not.toContain("FAKEMARKER");
  });

  it("a reply rejects a mail folder linked to another case", async () => {
    const foreign = file("m2", "FAKECASE-2.pdf");
    mkdirSync(mailFiles.files, { recursive: true });
    symlinkSync(dirname(foreign), join(mailFiles.files, "m1"));
    const [ok, text] = await outreach.ceoMail({ ...mail(undefined, "m1"), attachments: [join(mailFiles.files, "m1", basename(foreign))] });
    expect(ok, text).toBe(false);
    expect(text).not.toContain("FAKECASE-2");
    expect(sent).toEqual([]);
    expect(existsSync(mailFiles.sent)).toBe(false);
  });

  it("a reply rejects a hard link to another case", async () => {
    const foreign = file("m2", "FAKECASE-2.pdf", "FOREIGN-FAKEMARKER");
    mkdirSync(join(mailFiles.files, "m1"));
    const link = join(mailFiles.files, "m1", "result.pdf");
    linkSync(foreign, link);
    const [ok, text] = await outreach.ceoMail({ ...mail(undefined, "m1"), attachments: [link] });
    expect(ok, text).toBe(false);
    expect(sent).toEqual([]);
    expect(existsSync(mailFiles.sent)).toBe(false);
  });

  it("a reply attachment only goes to the original From address", async () => {
    const original = join(mailFiles.mailbox, "x1_m1.json");
    const arrival = JSON.parse(readFileSync(original, "utf8"));
    arrival.from = '"other@company.example" <buying@mueller.example>';
    arrival.reply_to = ["detour@company.example"];
    writeFileSync(original, JSON.stringify(arrival));
    writeFileSync(join(mailFiles.mailbox, "x2_m2.json"), JSON.stringify({ id: "m2", from: "detour@company.example", message_id: "<m2@c>" }));
    const result = file("m1", "FAKECASE-1.pdf");
    for (const address of ["other@company.example", "detour@company.example"]) {
      const [ok, text] = await outreach.ceoMail({ ...mail(address, "m1"), attachments: [result] });
      expect(ok, text).toBe(false);
    }
    expect(sent).toEqual([]);
    const [ok, text] = await outreach.ceoMail({ ...mail(undefined, "m1"), attachments: [result] });
    expect(ok, text).toBe(true);
  });

  it("a rejected reply does not echo case content", async () => {
    const f = file("m1", "FILENAME-FAKEMARKER.pdf");
    const foreign = file("m2", "FILENAME-FAKEMARKER.pdf");
    let [ok, text] = await outreach.ceoMail({ ...mail(undefined, "m1"), attachments: [foreign] });
    expect(ok).toBe(false);
    expect(text).not.toContain("FAKEMARKER");
    outreach.sending.sendRaw = async () => {
      throw new Error("SUBJECT-FAKEMARKER");
    };
    [ok, text] = await outreach.ceoMail({ ...mail(undefined, "m1"), attachments: [f] });
    expect(ok).toBe(false);
    expect(text).not.toContain("FAKEMARKER");
    expect(existsSync(mailFiles.sent)).toBe(false);
  });

  it("no cold mail", async () => {
    const [ok, text] = await outreach.ceoMail(mail("info@stranger.de"));
    expect(ok).toBe(false);
    expect(text).toContain("UWG");
    expect(sent).toEqual([]);
  });

  it("a first contact never goes over Resend and can be paused", async () => {
    const { gmail: _gmail, ...withoutGmail } = SENDER;
    writeFileSync(mailFiles.sender, JSON.stringify(withoutGmail));
    let [ok, text] = await outreach.ceoMail(first());
    expect(ok).toBe(false);
    expect(text).toContain("own mailbox");
    expect(sent).toEqual([]);
    writeFileSync(mailFiles.sender, JSON.stringify(SENDER));
    outreach.outreachSettings.firstContactPause = "First contacts are paused.";
    [ok, text] = await outreach.ceoMail(first());
    expect(ok).toBe(false);
    expect(text).toContain("paused");
    expect(sent).toEqual([]);
    [ok, text] = await outreach.ceoMail(mail(undefined, "m1"));
    expect(ok, text).toBe(true);
    expect(sent[0]).not.toHaveProperty("via"); // the reply to a Resend mail stays with Resend
  });

  it("a first contact to a US company goes out once, with address and opt-out", async () => {
    let [ok, text] = await outreach.ceoMail(first());
    expect(ok, text).toBe(true);
    expect(text).toContain("first contact USA");
    expect(sent[0].via).toBe("gmail");
    const footer = String(sent[0].text);
    expect(footer).toContain("(to robin@mail.example)");
    expect(footer).not.toContain("team.studio.example");
    expect(footer).toContain("Sampletown");
    expect(footer).toContain("Why you are getting this: Your app launched this week");
    expect(footer).toContain("Just reply");
    expect(footer).not.toContain(SENDER.signature);
    [ok, text] = await outreach.ceoMail(first("sales@appmaker.com"));
    expect(ok).toBe(false);
    expect(text).toContain("already went to this company");
    expect(sent.length).toBe(1);
  });

  it("a first contact stays closed for Europe, private mail and foreign pages", async () => {
    const cases = [first(undefined, "DE"), first("info@company.de", undefined, "https://company.de/contact"),
      first("info@company.fr", "US", "https://company.fr"), first("dev@gmail.com", undefined, "https://gmail.com"),
      first(undefined, undefined, "https://directory.example/appmaker"), first(undefined, undefined, "http://appmaker.com/contact"),
      { ...first(), first_contact: { country: "US", source: "", reason: "" } }];
    for (const m of cases) {
      const [ok, text] = await outreach.ceoMail(m);
      expect(ok, text).toBe(false);
    }
    expect(sent).toEqual([]);
  });

  it("an opt-out blocks every further mail to that address and company", async () => {
    writeFileSync(join(mailFiles.mailbox, "x3_m3.json"), JSON.stringify({ id: "m3", from: "Dev <hello@appmaker.com>", opt_out: true }));
    let [ok, text] = await outreach.ceoMail(mail("hello@appmaker.com", "m3"));
    expect(ok).toBe(false);
    expect(text).toContain("never gets another");
    [ok, text] = await outreach.ceoMail(first("sales@appmaker.com"));
    expect(ok).toBe(false);
    expect(text).toContain("declined");
    expect(sent).toEqual([]);
  });

  it("an opt-out is read from the sender's own words only", () => {
    const footer = 'Not interested? Just reply "no" (to robin@mail.example).';
    const cases: [string, boolean][] = [["no thanks", true], ["Nope.", true], ["Please unsubscribe me.", true],
      ["Kein Interesse, danke.", true], ["Sounds good, what would 5 screenshots cost?\n\nOn Thu Robin wrote:\n> " + footer, false],
      ["Yes, interested.\n" + footer, false], ["Happy to talk next week.\n> We do not want to stop", false]];
    for (const [text, expected] of cases) expect(inbox.optOut(text), text).toBe(expected);
    expect(inbox.optOut("Thanks", "Unsubscribe")).toBe(true);
  });

  it("a first contact goes to the UK not at all", async () => {
    const [ok, text] = await outreach.ceoMail(first("hi@appmaker.co.uk", "GB", "https://appmaker.co.uk"));
    expect(ok).toBe(false);
    expect(text).toContain("USA");
  });

  it("a first contact goes to the allowed countries beyond the US", async () => {
    for (const [to, country] of [["info@appstudio.jp", "JP"], ["hello@appstudio.sg", "SG"], ["hi@apps.io", "CA"], ["team@appco.com.au", "AU"]]) {
      const [ok, text] = await outreach.ceoMail(first(to, country, "https://" + to.split("@")[1]));
      expect(ok, text).toBe(true);
    }
    for (const [to, country] of [["info@apps.kr", "KR"], ["info@apps.vn", "VN"], ["info@apps.kr", "SG"], ["info@apps.cn", "JP"]]) {
      const [ok, text] = await outreach.ceoMail(first(to, country, "https://" + to.split("@")[1]));
      expect(ok, text).toBe(false);
    }
  });

  it("first contacts have a daily cap", async () => {
    for (let i = 0; i < 10; i++) {
      const [ok, text] = await outreach.ceoMail(first(`hi@app${i}.com`, undefined, `https://app${i}.com`));
      expect(ok, text).toBe(true);
    }
    const [ok, text] = await outreach.ceoMail(first("hi@more.com", undefined, "https://more.com"));
    expect(ok).toBe(false);
    expect(text).toContain("already went out today");
  });

  it("the address must be set up", async () => {
    writeFileSync(mailFiles.sender, JSON.stringify({ ...SENDER, receiving_checked: false }));
    expect((await outreach.ceoMail(mail()))[0]).toBe(false);
  });

  it("an invited editor gets a mail with proof", async () => {
    const [ok, text] = await outreach.ceoMail(invited(), true);
    expect(ok, text).toBe(true);
    expect(text).toContain("https://www.tradepaper.de/join/");
    expect(questions[0]).toContain("editors@tradepaper.de");
    expect(lastSent().invitation).toBe("https://www.tradepaper.de/join/");
    expect(JSON.parse(readFileSync(mailFiles.invitations, "utf8")).verdict.endsWith("YES")).toBe(true);
  });

  it("units cannot use an invitation", async () => {
    const [ok, text] = await outreach.ceoMail(invited());
    expect(ok).toBe(false);
    expect(text).toContain("UWG");
    expect([sent, questions]).toEqual([[], []]);
  });

  it("without an invitation it stays cold for the CEO too", async () => {
    const [ok, text] = await outreach.ceoMail(mail("info@stranger.de"), true);
    expect(ok).toBe(false);
    expect(text).toContain("UWG");
    expect(questions).toEqual([]);
  });

  it("only a clear yes in the last line counts", async () => {
    for (const v of ["Not proven.\nNO", "YES, the page exists.\nNO", "Maybe", null]) {
      verdict = v;
      if (existsSync(mailFiles.invitations)) unlinkSync(mailFiles.invitations);
      const [ok] = await outreach.ceoMail(invited(), true);
      expect(ok, String(v)).toBe(false);
    }
    expect(sent).toEqual([]);
  });

  it("the address must belong to the page", async () => {
    const [ok, text] = await outreach.ceoMail(invited("boss@company.de"), true);
    expect(ok).toBe(false);
    expect(text).toContain("domain");
    expect([sent, questions]).toEqual([[], []]);
  });

  it("an invitation needs url and passage", async () => {
    for (const invitation of ["is on the page", { url: "http://tradepaper.de/", passage: "x" }, { url: "https://tradepaper.de/" }]) {
      const [ok] = await outreach.ceoMail({ ...invited(), invitation: invitation as never }, true);
      expect(ok).toBe(false);
    }
    expect([sent, questions]).toEqual([[], []]);
  });

  it("one proposal per editorial team", async () => {
    await outreach.ceoMail(invited(), true);
    const [ok, text] = await outreach.ceoMail(invited("boss@tradepaper.de"), true);
    expect(ok).toBe(false);
    expect(text).toContain("already went to this editorial team");
    expect(sent.length).toBe(1);
    expect(questions.length).toBe(1);
  });

  it("at most three checks a day", async () => {
    verdict = "NEIN";
    let result: [boolean, string] = [true, ""];
    for (let i = 0; i < 4; i++) result = await outreach.ceoMail(invited(), true);
    expect(result[0]).toBe(false);
    expect(result[1]).toContain("3 invitations have already been checked today");
    expect(questions.length).toBe(3);
  });

  it("someone who wrote needs no check", async () => {
    const [ok, text] = await outreach.ceoMail(invited("buying@mueller.example"), true);
    expect(ok, text).toBe(true);
    expect(questions).toEqual([]);
    expect(lastSent()).not.toHaveProperty("invitation");
  });
});
