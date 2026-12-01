import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, paths, strftime } from "@avs/core";
import { handle, telegram } from "@avs/telegram";
import type { CeoAnswer, CeoState } from "@avs/shared";
import { answer, setUpCompany, type TestCompany } from "../../testing/company.js";
import { wire } from "../../wiring.js";
import { applyAnswer, ceoActions } from "../ceo/answer.js";
import { agentEnv } from "../ceo/means.js";
import { config } from "../ceo/settings.js";
import { readInbox } from "../units/messages.js";
import { offerPost, openPostsText, posts } from "../units/posts.js";
import { forYou, settingsView } from "../../hq/views.js";
import { setSwitch } from "../../hq/edits.js";
import { CEO, UNIT, first } from "../../scheduler/rules.js";
import { approvals, decideApproval, freedom, freedomActions, freedomNotes, openApprovals } from "./freedom.js";
import { capReached, forgetWeekTokens, weekTokens } from "./token-cap.js";

// The founder sets per kind of outward action whether the company does it itself, asks first or never does it, and
// caps the tokens of a week.

let t: TestCompany;
const savedActions = { ...freedomActions };
const savedTelegram = { ...telegram };
let sent: string[];
beforeEach(() => {
  t = setUpCompany(true);
  sent = [];
  ceoActions.ceoMail = async (m) => {
    sent.push(m.to);
    return [true, `Mail to ${m.to} sent.`];
  };
  freedomActions.mail = async (m) => {
    sent.push(m.to);
    return [true, `Mail to ${m.to} sent.`];
  };
  freedomActions.publish = async (mode) => [true, `Website ${mode}.`];
  forgetWeekTokens();
});
afterEach(() => {
  Object.assign(freedomActions, savedActions);
  Object.assign(telegram, savedTelegram);
  t.restore();
});

const mail = { to: "buyer@shop.example", subject: "Hello", text: "A short note.", in_reply_to: null, attachments: [], first_contact: null };
const apply = (a: Record<string, unknown>, st: CeoState = { notes: [] }) =>
  applyAnswer(config(), st, answer(a) as unknown as CeoAnswer, "b").then(() => st);

describe("freedom per kind of action", () => {
  it("everything is the company's own until the founder says otherwise", async () => {
    expect(freedom("mail")).toBe("self");
    expect(freedomNotes()).toEqual([]);
    await apply({ mails: [mail] });
    expect(sent).toEqual(["buyer@shop.example"]);
  });

  it("a mail that has to ask waits for the founder, goes out on yes and the CEO hears it", async () => {
    t.config({ freedom: { mail: "ask" } });
    const st = await apply({ mails: [mail] });
    expect(sent).toEqual([]);
    expect(st.notes!.join(" ")).toContain("waits as f1");
    expect(t.told().at(-1)).toContain('Reply "yes f1"');
    expect(openApprovals().map((a) => a.kind)).toEqual(["mail"]);
    expect(forYou()[0]).toMatchObject({ approval: "1", title: "The CEO: Sending mails" });
    expect(await decideApproval("f1", true)).toContain("Mail to buyer@shop.example sent.");
    expect(sent).toEqual(["buyer@shop.example"]);
    expect(approvals()["1"].status).toBe("allowed");
    expect(readInbox("ceo").at(-1)!.text).toContain("allowed f1");
    expect(await decideApproval("1", true)).toContain("already been decided");
  });

  it("never means not at all, and the agents are told", async () => {
    t.config({ freedom: { mail: "never", spend: "ask" } });
    const st = await apply({ mails: [mail] });
    expect(sent).toEqual([]);
    expect(openApprovals()).toEqual([]);
    expect(st.notes!.join(" ")).toContain("not allowed in this company");
    const [, notes] = agentEnv(config());
    expect(notes.join(" ")).toContain("sending mails is not allowed");
    expect(notes.join(" ")).toContain("before you spend money, ask");
  });

  it("putting the website live can wait for the founder; a preview does not", async () => {
    t.config({ freedom: { publish: "ask" } });
    let published: string[] = [];
    ceoActions.publishWebsite = async (mode) => {
      published.push(mode);
      return [true, `Website ${mode}.`];
    };
    await apply({ website: "preview" });
    await apply({ website: "live" });
    expect(published).toEqual(["preview"]);
    expect(openApprovals()[0].kind).toBe("publish");
    published = [];
    expect(await decideApproval("1", false)).toContain("Not allowed");
    expect(approvals()["1"].status).toBe("refused");
  });

  it("with ask the founder decides post drafts instead of the CEO; never stops them", async () => {
    t.config({ freedom: { post: "ask" } });
    const note: string[] = [];
    expect(offerPost("marketing", { platform: "X", text: "Our new feature", image: null }, note)).toBe(1);
    expect(note.join(" ")).toContain("approval");
    expect(openPostsText(config())).toEqual([]); // the CEO does not decide it
    expect(first(CEO, {})[2]).not.toBe("ceo_post");
    expect(openApprovals()[0]).toMatchObject({ kind: "post", payload: "1" });
    await decideApproval("1", false);
    expect(posts()["1"].status).toBe("rejected");
    t.config({ freedom: { post: "never" } });
    expect(offerPost("marketing", { platform: "X", text: "Again", image: null }, note)).toBe(0);
  });

  it("the founder decides with yes f1 on Telegram and in the Zentrale's settings", async () => {
    Object.assign(telegram, { state: t.tmp, ceo: true });
    wire();
    t.config({ freedom: { mail: "ask" } });
    await apply({ mails: [mail] });
    expect(await handle({ text: "yes f1", chat: { id: 1 } })).toContain("Mail to buyer@shop.example sent.");
    expect(await setSwitch({ what: "freedom", action: "post", value: "never" })).toBe(true);
    expect(await setSwitch({ what: "freedom", action: "post", value: "sometimes" })).toBeNull();
    expect(freedom("post")).toBe("never");
    expect(settingsView().freedom).toMatchObject({ mail: "ask", post: "never", publish: "self" });
  });
});

describe("the weekly token cap", () => {
  const block = (who: string, day: Date, tokens: number) => {
    const dir = join(paths.logs, who, `${strftime(day, "%Y%m%d")}-090000`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "outcome.json"), JSON.stringify({ usage: { input_tokens: tokens, cached_input_tokens: 0, output_tokens: 0 } }));
  };

  it("stops every block once the last seven days reach it, and tells the founder once", async () => {
    block("ceo", new Date(), 3_000_000);
    block("ceo", addDays(new Date(), -3), 2_500_000);
    block("ceo", addDays(new Date(), -9), 9_000_000); // older than a week
    expect(weekTokens()).toBe(5_500_000);
    expect(capReached()).toBe(false); // no cap set
    expect(await setSwitch({ what: "token_cap_week", value: 5 })).toBe(true);
    expect(config().token_cap_week).toBe(5_000_000);
    expect(capReached()).toBe(true);
    expect(t.told().filter((x) => x.includes("your cap is 5 million")).length).toBe(1);
    expect(capReached()).toBe(true);
    expect(t.told().filter((x) => x.includes("your cap is 5 million")).length).toBe(1);
    expect(first(CEO, {})[2]).toBe("ceo_tokens");
    const [name, v] = Object.entries(t.units)[0];
    expect(first(UNIT, name, v as never, {})[2]).toBe("u_tokens");
    expect(settingsView()).toMatchObject({ token_cap_week: 5, week_tokens: 5.5 });
    expect(await setSwitch({ what: "token_cap_week", value: 0 })).toBe(true);
    expect(capReached()).toBe(false);
    expect(t.told().at(-1)).toContain("works again");
  });
});
