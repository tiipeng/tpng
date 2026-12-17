import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isoLocal, paths } from "@avs/core";
import { mailFiles, mailHooks, outreach } from "@avs/mail";
import { approvals, askFirst, decideApproval, settleCutOff } from "../agents/company/freedom.js";
import { readInbox } from "../agents/units/messages.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey } from "./auth.js";
import { translator } from "./translate.js";
import { de } from "./locales/de.js";

// A phone and a computer decide about the same mail. HQ says on both what became of it, and never takes an answer that
// came too late for the one that counted. The mail goes the real way up to the provider, which is a silent double.

interface Seen { for_you: { approval?: string; draft?: string }[]; decided_mails: { id: string; draft: string; state: string; text: string | null; why: string | null }[] }

let t: TestCompany;
let out: string[];
let provider: () => Promise<void>;
const savedKey = { ...hqKey };
const savedSending = { ...outreach.sending };
const savedHooks = { ...mailHooks };

beforeEach(() => {
  t = setUpCompany(true);
  hqKey.key = () => "invented";
  out = [];
  provider = async () => undefined;
  const no = async (): Promise<never> => { throw new Error("no other way out in the test"); };
  Object.assign(outreach.sending, { sendGmail: no, noticeToSelf: no, sendRaw: async (b: outreach.Body) => {
    await provider();
    out.push(b.text);
    return "silent-1";
  } });
  Object.assign(mailHooks, { question: async () => null, persons: () => [], studio: () => "" });
  writeFileSync(mailFiles.sender, JSON.stringify({ from: "Robin <robin@studio.example>", allowed_domains: ["studio.example"], receiving_checked: true, signature: "Robin" }));
  mkdirSync(mailFiles.mailbox, { recursive: true });
  customer();
});
afterEach(() => {
  Object.assign(hqKey, savedKey);
  Object.assign(outreach.sending, savedSending);
  Object.assign(mailHooks, savedHooks);
  t.restore();
});

const customer = (more: object = {}) => writeFileSync(join(mailFiles.mailbox, "x_m1.json"), JSON.stringify({ id: "m1", from: "Kim <kim@shop.example>",
  message_id: "<m1@shop.example>", created_at: new Date().toISOString(), text: "Tuesday or Wednesday?", ...more }));
const propose = (reply = true) => {
  askFirst("mail", "sales", "Lena", "mail to kim@shop.example: Date", { to: "kim@shop.example", subject: "Date", text: "Tuesday suits us.", ...(reply ? { in_reply_to: "m1" } : {}) });
  return Object.keys(approvals()).at(-1)!;
};
const device = async () => {
  const cookie = (await hqApp().request("/signin?t=invented")).headers.get("Set-Cookie")!.split(";")[0];
  return {
    decide: async (id: string, ok: boolean, text?: string, draft?: string): Promise<[number, string]> => {
      const r = await hqApp().request("/approval", { method: "POST", headers: { Cookie: cookie, "X-HQ": "1" }, body: JSON.stringify({ id, ok, text, draft }) });
      return [r.status, await r.text()];
    },
    sees: async (): Promise<Seen> => (await hqApp().request("/situation", { headers: { Cookie: cookie } })).json() as Promise<Seen>,
  };
};
const waits = (s: Seen, id: string) => s.for_you.some((f) => f.approval === id);
const of = (s: Seen, id: string) => (s.decided_mails ?? []).find((m) => m.id === id);
const TOO_LATE = "This was already decided, so your answer did not count.";

describe("a mail decided on two devices", () => {
  it("is shown as being sent while it goes out, and a second yes or a no is told that it came too late", async () => {
    const [phone, desk] = [await device(), await device()];
    const id = propose();
    let go = () => undefined as void;
    provider = () => new Promise((ok) => { go = ok; });
    const first = desk.decide(id, true, "From the computer.");
    await new Promise((ok) => setTimeout(ok, 20));
    const during = await phone.sees();
    expect(waits(during, id)).toBe(false);
    expect(of(during, id)).toMatchObject({ state: "sending", text: null }); // neither the old text nor the new one, which is not kept yet
    expect(await phone.decide(id, true, "From the phone.")).toEqual([400, TOO_LATE]);
    expect(await phone.decide(id, false, "Please do not.")).toEqual([400, TOO_LATE]);
    go();
    expect((await first)[0]).toBe(204);
    for (const d of [phone, desk]) expect(of(await d.sees(), id)).toMatchObject({ state: "sent", text: "From the computer.", why: null });
    expect(out).toEqual(["From the computer.\n\nRobin"]);
    expect(readInbox("sales").some((m) => m.text.includes("Please do not."))).toBe(false);
    expect(translator(de)(TOO_LATE)).toBe("Das war schon entschieden, deine Antwort zählt nicht mehr.");
  });

  it("the other device sees a no without the private reason, and its late yes sends nothing", async () => {
    const [phone, desk] = [await device(), await device()];
    const id = propose();
    expect((await phone.decide(id, false, "Too early."))[0]).toBe(204);
    expect(await desk.decide(id, true)).toEqual([400, TOO_LATE]);
    expect(of(await desk.sees(), id)).toMatchObject({ state: "refused", text: "Tuesday suits us.", why: null });
    expect(out).toEqual([]);
  });

  it("a mail that did not go out says why; one the provider did not confirm may have gone out all the same", async () => {
    const d = await device();
    provider = async () => { throw new Error("Resend 422: {\"message\":\"account acme-7 is blocked\"}"); };
    const refusedByProvider = propose(false);
    await d.decide(refusedByProvider, true);
    expect(of(await d.sees(), refusedByProvider)).toMatchObject({ state: "failed", why: "the provider did not accept it." });
    provider = async () => { throw new Error("Resend 502: bad gateway"); };
    const brokenProvider = propose(false);
    await d.decide(brokenProvider, true);
    expect(of(await d.sees(), brokenProvider)).toMatchObject({ state: "unsure", why: null });
    provider = async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
    for (const reply of [true, false]) {
      const id = propose(reply);
      await d.decide(id, true, "Changed by the founder.");
      expect(of(await d.sees(), id)).toMatchObject({ state: "unsure", text: "Changed by the founder.", why: null });
    }
    customer({ opt_out: true });
    const id = propose();
    await d.decide(id, true);
    expect(of(await d.sees(), id)).toMatchObject({ state: "failed", why: "this address declined further mail and never gets another one." });
    expect(out).toEqual([]);
  });

  it("a restart while it went out leaves it unclear: no device can send it again, and the founder and whoever asked hear it once", async () => {
    const d = await device();
    const id = propose();
    let go = () => undefined as void;
    provider = () => new Promise((ok) => { go = ok; });
    const cut = d.decide(id, true); // the file now reads as it does when HQ ends before the provider answers
    await new Promise((ok) => setTimeout(ok, 20));
    const file = join(t.tmp, "approvals.json");
    const all = JSON.parse(readFileSync(file, "utf8"));
    expect(all[id].status).toBe("begun");
    expect(await d.decide(id, true)).toEqual([400, TOO_LATE]);
    all[id].sending.since = isoLocal(new Date(Date.now() - 11 * 60_000));
    writeFileSync(file, JSON.stringify(all));
    const s = await d.sees();
    expect(waits(s, id)).toBe(false);
    expect(of(s, id)).toMatchObject({ state: "unsure", text: "Tuesday suits us." });
    const before = [t.told().length, readInbox("sales").length];
    settleCutOff();
    settleCutOff();
    expect(approvals()[id].status).toBe("unclear");
    expect([t.told().length, readInbox("sales").length]).toEqual([before[0] + 1, before[1] + 1]);
    expect(t.told().at(-1)).toContain(`nobody heard how it ended (f${id})`);
    expect(translator(de)(t.told().at(-1)!)).toMatch(/^Du hast das erlaubt, und der Ausgang ist unklar \(f1\):\nMail an .+\nDer Vorgang begann am /);
    expect(await d.decide(id, true)).toEqual([400, TOO_LATE]);
    expect(await d.decide(id, false, "Rather not.")).toEqual([400, TOO_LATE]);
    expect(of(await d.sees(), id)).toMatchObject({ state: "unsure", why: null });
    // it was only slow: what really happened counts
    go();
    await cut;
    expect(of(await d.sees(), id)).toMatchObject({ state: "sent" });
    expect(out).toHaveLength(1);
  });

  it("a changed text that was cut off on the way is not shown as the old one, until it is known what went out", async () => {
    const d = await device();
    const id = propose();
    let go = () => undefined as void;
    provider = () => new Promise((ok) => { go = ok; });
    const cut = d.decide(id, true, "Wednesday is better.");
    await new Promise((ok) => setTimeout(ok, 20));
    const file = join(t.tmp, "approvals.json");
    const all = JSON.parse(readFileSync(file, "utf8"));
    all[id].sending.since = isoLocal(new Date(Date.now() - 11 * 60_000));
    writeFileSync(file, JSON.stringify(all));
    expect(of(await d.sees(), id)).toMatchObject({ state: "unsure", text: null, why: null });
    settleCutOff();
    expect(approvals()[id].status).toBe("unclear");
    expect(of(await d.sees(), id)).toMatchObject({ state: "unsure", text: null, why: null });
    go();
    await cut;
    expect(of(await d.sees(), id)).toMatchObject({ state: "sent", text: "Wednesday is better." });
  });

  it("what a device keeps for a mail belongs to it from the question to the end, and to no mail with the same number elsewhere", async () => {
    const d = await device();
    askFirst("mail", "sales", "Lena", "mail to kim@shop.example: Date (held: a doubt)", { to: "kim@shop.example", subject: "Date", text: "Tuesday suits us.", in_reply_to: "m1" });
    askFirst("publish", "marketing", "Jonas", "the website", "live");
    const asked = await d.sees();
    const keys = asked.for_you.filter((f) => f.approval).map((f) => f.draft);
    expect(keys).toEqual([expect.stringMatching(/^[\w-]{43}$/), expect.stringMatching(/^[\w-]{43}$/)]);
    expect(keys[0]).not.toBe(keys[1]);
    const file = join(t.tmp, "approvals.json");
    const open = readFileSync(file, "utf8");
    // another company on the same address: the same number, the same minute, the same mail
    const state = paths.state;
    paths.state = join(t.tmp, "elsewhere");
    mkdirSync(paths.state);
    writeFileSync(join(paths.state, "approvals.json"), open);
    try {
      expect((await d.sees()).for_you.find((f) => f.approval === "1")?.draft).not.toBe(keys[0]);
      // The old page can still be open when the founder taps Yes.
      for (const ok of [true, false]) {
        expect((await d.decide("1", ok, "For the first company.", keys[0]))[0]).toBe(400);
        expect(approvals()["1"].status).toBe("open");
      }
      expect(out).toHaveLength(0);
    } finally {
      paths.state = state;
    }
    const begun = JSON.parse(open);
    Object.assign(begun["1"], { status: "begun", sending: { since: isoLocal(new Date()), changed: true } });
    writeFileSync(file, JSON.stringify(begun));
    expect(of(await d.sees(), "1")).toMatchObject({ state: "sending", draft: keys[0] });
    Object.assign(begun["1"], { status: "unclear", decided: begun["1"].sending.since });
    writeFileSync(file, JSON.stringify(begun));
    expect(of(await d.sees(), "1")).toMatchObject({ state: "unsure", draft: keys[0] });
    writeFileSync(file, open);
    expect((await d.decide("1", true, "Wednesday is better.", keys[0]))[0]).toBe(204);
    expect(of(await d.sees(), "1")).toMatchObject({ state: "sent", draft: keys[0] });
  });

  it("an error on the way leaves the mail waiting as it was, without a note", async () => {
    const d = await device();
    const id = propose();
    const sender = readFileSync(mailFiles.sender, "utf8");
    writeFileSync(mailFiles.sender, "{ broken");
    expect(await d.decide(id, true)).toEqual([400, ""]);
    writeFileSync(mailFiles.sender, sender);
    expect(approvals()[id]).toMatchObject({ status: "open" });
    expect(approvals()[id].sending).toBeUndefined();
    expect(waits(await d.sees(), id)).toBe(true);
  });

  it("HQ keeps a day of them: every one that did not go out, and the last five others", async () => {
    const d = await device();
    customer({ opt_out: true });
    const failed = propose();
    await decideApproval(failed, true);
    customer();
    const sent = Array.from({ length: 7 }, () => propose());
    for (const id of sent) await decideApproval(id, true);
    const ids = (await d.sees()).decided_mails.map((m) => m.id);
    expect(ids).toEqual([...sent.slice(-5).reverse(), failed]);
    const file = join(t.tmp, "approvals.json");
    const all = JSON.parse(readFileSync(file, "utf8"));
    for (const a of Object.values(all) as { decided: string }[]) a.decided = isoLocal(new Date(Date.now() - 25 * 3600_000));
    writeFileSync(file, JSON.stringify(all));
    expect((await d.sees()).decided_mails).toEqual([]);
  });
});
