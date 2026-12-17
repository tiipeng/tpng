import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isoLocal, logger } from "@avs/core";
import { mailFiles, outreach } from "@avs/mail";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { readInbox } from "../units/messages.js";
import { offerPost, postDecision, posts } from "../units/posts.js";
import * as hq from "./freedom.js";

// HQ and the service are two processes, and the founder answers in either. An approval is carried out at most once. A
// second instance of the module stands for the other process: they share the files and nothing in memory.

const service = await import("./freedom.js?service" as string) as typeof hq;

let t: TestCompany;
let out: string[];
let go: () => void;
const saved = { ...hq.freedomActions };
const savedSending = { ...outreach.sending };
beforeEach(() => {
  t = setUpCompany(true);
  t.config({ freedom: { mail: "ask", contact: "ask", post: "ask", publish: "ask" } });
  out = [];
  for (const p of [hq, service]) {
    p.freedomActions.mail = async (m) => {
      out.push(m.text);
      await new Promise<void>((ok) => { go = ok; });
      return [true, `Mail to ${m.to} sent.`];
    };
  }
});
afterEach(() => {
  Object.assign(hq.freedomActions, saved);
  Object.assign(service.freedomActions, saved);
  Object.assign(outreach.sending, savedSending);
  t.restore();
});

const ask = () => {
  hq.askFirst("mail", "sales", "Lena", "mail to kim@shop.example: Date", { to: "kim@shop.example", subject: "Date", text: "Tuesday." });
  return Object.keys(hq.approvals()).at(-1)!;
};
const DECIDED = "has already been decided";

describe("an approval answered in two processes", () => {
  it("does not replace a waiting approval when an older entry is missing", () => {
    ask();
    const id = ask();
    const previous = hq.approvals()[id];
    writeFileSync(join(t.tmp, "approvals.json"), JSON.stringify({ [id]: previous }));
    expect(ask()).toBe("3");
    expect(hq.approvals()[id]).toEqual(previous);
  });

  it("never issues the same number twice if the saved numbers cannot be read", () => {
    const file = join(t.tmp, "approvals.json");
    const broken = JSON.stringify({ invalid: { status: "open" } });
    writeFileSync(file, broken);
    expect(ask).toThrow("number");
    expect(hq.approvals()).toEqual(JSON.parse(broken));
  });

  it("goes out once, with the text of whoever came first", async () => {
    const id = ask();
    const first = hq.decideApproval(id, true, "Wednesday.");
    const pending = hq.approvals()[id];
    expect(await service.decideApproval(id, true)).toContain(DECIDED);
    expect(await service.decideApproval(id, false, "Please do not.")).toContain(DECIDED);
    go();
    expect(await first).toContain("sent");
    expect(out).toEqual(["Wednesday."]);
    expect(pending.sending).toEqual({ since: expect.any(String), changed: true });
    expect(JSON.stringify(pending)).not.toContain("Wednesday.");
    expect(hq.approvals()[id]).toMatchObject({ status: "allowed", payload: { text: "Wednesday." } });
    expect(hq.approvals()[id].sending).toBeUndefined();
    expect(hq.approvals()[id]).not.toHaveProperty("reason");
  });

  it("a no that came first stays a no", async () => {
    const id = ask();
    await service.decideApproval(id, false, "Too early.");
    expect(await hq.decideApproval(id, true)).toContain(DECIDED);
    expect(out).toEqual([]);
    expect(hq.approvals()[id].status).toBe("refused");
    expect(JSON.stringify(hq.approvals()[id])).not.toContain("Too early.");
    expect(readInbox("sales").at(-1)!.text).toContain("Too early.");
  });

  it("what else is asked and decided meanwhile stays", async () => {
    const id = ask();
    const first = hq.decideApproval(id, true);
    const [other, third] = [ask(), ask()];
    await service.decideApproval(other, false);
    go();
    await first;
    expect(Object.values(hq.approvals()).map((a) => [a.id, a.status])).toEqual([[id, "allowed"], [other, "refused"], [third, "open"]]);
  });

  it("a post allowed in HQ does not go out again by its number on Telegram", async () => {
    offerPost("marketing", { platform: "threads", text: "A plain post." }, []);
    const file = join(t.tmp, "approvals.json");
    const open = hq.approvals();
    writeFileSync(file, JSON.stringify({ 1: { ...open["1"], status: "begun", sending: { since: isoLocal(new Date()) } } })); // HQ, a moment ago
    expect(await postDecision("1", true)).toBe("Post 1 has already been decided.");
    expect(posts()["1"].status).toBe("waiting");
    writeFileSync(file, JSON.stringify(open));
    expect(await postDecision("1", false)).toContain("rejected");
    expect(await hq.decideApproval("1", true)).toContain(DECIDED);
  });
});

describe("an approval whose end is not known", () => {
  it("an error while the website went live leaves it unclear at once, and it is not tried again", async () => {
    let tries = 0;
    hq.freedomActions.publish = async () => {
      tries++;
      throw new Error("cut off");
    };
    hq.askFirst("publish", "marketing", "Jonas", "put the website live", "live");
    await expect(hq.decideApproval("1", true)).rejects.toThrow("cut off");
    expect(await hq.decideApproval("1", true)).toMatch(/has already been decided\. It began on .+ may have gone out/);
    expect(tries).toBe(1);
    expect(hq.approvals()["1"].status).toBe("unclear");
    expect(readInbox("marketing").at(-1)!.text).toContain("nobody heard how it ended");
    expect(t.told().at(-1)).toContain("nobody heard how it ended (f1)");
  });

  it.each([false, true])("a mail that is out cannot be sent again if recording it fails (log also fails: %s)", async (logFails) => {
    Object.assign(hq.freedomActions, saved);
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "Robin <robin@studio.example>", allowed_domains: ["studio.example"], receiving_checked: true }));
    writeFileSync(join(mailFiles.mailbox, "x_m1.json"), JSON.stringify({ id: "m1", from: "Kim <kim@shop.example>", created_at: new Date().toISOString() }));
    outreach.sending.sendRaw = async (b) => {
      out.push(b.text);
      mailFiles.sent = join(t.tmp, "blocked");
      mkdirSync(mailFiles.sent);
      return "silent-1";
    };
    const id = ask();
    const old = logger.log;
    if (logFails) logger.log = () => { throw new Error("log unavailable"); };
    try {
      await hq.decideApproval(id, true).catch(() => {});
    } finally {
      logger.log = old;
    }
    expect(hq.approvals()[id].status).toBe("allowed");
    expect(await hq.decideApproval(id, true)).toContain(DECIDED);
    expect(out).toHaveLength(1);
    expect(hq.approvals()[id].result).toContain("sent, but not noted");
  });
});
