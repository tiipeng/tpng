import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHours, isoLocal, parseIso } from "@avs/core";
import { inbox, mailFiles } from "@avs/mail";
import { codexChromeWorld, forgetCodexChrome, rules } from "@avs/runtimes";
import { CHROME_BLOCK_TOKEN } from "@avs/runtimes/chrome-session";
import { handle, statusText, telegram } from "@avs/telegram";
import { ceoDue, runCeoBlock } from "../ceo/block.js";
import { founderMessages, save as saveCeo, state as ceoState } from "../ceo/settings.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { wire } from "../../wiring.js";
import { access, accesses } from "./accesses.js";
import { runBlock, unitDue } from "./block.js";
import { deliver, readInbox, takeInbox } from "./messages.js";
import { assign, order } from "./orders.js";
import { digestIfDue } from "./overview.js";
import { settings, unitNow, unitSettings, unitState } from "./settings.js";

// Exchange with the CEO, accesses, Telegram commands and the leading CEO.

let t: TestCompany;
const savedTelegram = { ...telegram };
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => {
  Object.assign(telegram, savedTelegram);
  t.restore();
});

const v = (name: string) => settings()[1][name];
const due = (name: string) => unitDue(name, v(name), unitState(name));
async function block(name: string, steps: Record<string, unknown>[], kind = "order", trigger = "New order"): Promise<void> {
  t.plan(...steps);
  await runBlock(name, kind, trigger);
}
const giveOrder = (name: string, text: string) => expect(assign(name, text)).toContain("Your order is with");
const lastPrompt = () => t.calls().at(-1)!.at(-1)!;
const argsOfLastCall = () => t.calls().at(-1)!.join(" ");
const unitNotes = (name = "marketing") => (unitState(name).notes ?? []).join(" ");
const ceoNotes = () => (ceoState().notes ?? []).join(" ");

function exchange(): void {
  t.units.marketing.exchange_ceo_hours = 2;
  t.config({ units: t.units });
  giveOrder("marketing", "Build reach.");
}

const distributable = () => t.config({ units: t.units, distributable: { apps: { Higgsfield: "asdk_h", Stripe: "asdk_s" }, mcp: ["jira"] } });

describe("exchange with the CEO", () => {
  it("marketing reports to the CEO on a fixed rhythm", async () => {
    exchange();
    const report = [{ to: "CEO", text: "Status: draft done.", wake: true }];
    await block("marketing", [{ answer: unitAnswer({ status: "continue", next_wake_up_hours: 12, messages: report }) }]);
    expect(lastPrompt()).toContain("Exchange with the CEO");
    expect(parseIso(unitState("marketing").next_due!).getTime()).toBeLessThanOrEqual(addHours(unitNow(), 2).getTime());
    expect(unitNotes()).not.toContain("report to the CEO is still missing");
    expect(readInbox("ceo").length).toBe(1);
  });

  it("a missing report is requested again", async () => {
    exchange();
    await block("marketing", [{ answer: unitAnswer({ results: [{ what: "Draft done.", evidence: "abc123" }] }) }]);
    expect(unitNotes()).toContain("report to the CEO is still missing");
  });

  it("with nothing new it may stay silent instead of repeating its obstacle", async () => {
    exchange();
    await block("marketing", [{ answer: unitAnswer() }]);
    expect(lastPrompt()).toContain("If there is nothing new, send no message.");
    expect(unitNotes()).not.toContain("report to the CEO is still missing");
  });

  it("an answer from the CEO does not demand another report", async () => {
    exchange();
    await block("marketing", [{ answer: unitAnswer() }], "message", "New message from ceo.");
    expect(lastPrompt()).not.toContain("Exchange with the CEO");
    expect(unitNotes()).not.toContain("report to the CEO is still missing");
  });

  it("the CEO must answer and hand out work", async () => {
    exchange();
    takeInbox("ceo");
    expect(deliver("marketing", "ceo", "Status: numbers are in.", true)[0]).toBe(true);
    t.plan({ answer: answer() });
    await runCeoBlock("report", "New message from the company.");
    expect(lastPrompt()).toContain("constant exchange with Jonas");
    expect(lastPrompt()).toContain("orders");
    expect(ceoNotes()).toContain("waiting for your answer");
    expect(deliver("marketing", "ceo", "Another status.", true)[0]).toBe(true);
    t.plan({ answer: answer({ messages: [{ to: "Jonas", text: "Good, keep going.", wake: false }],
      orders: [{ to: "review", text: "Check the numbers.", done_when: "Decided." }] }) });
    await runCeoBlock("report", "New message from the company.");
    expect(ceoNotes()).not.toContain("waiting for your answer");
    expect(order("review").text).toBe("Check the numbers.\n\nDone when: Decided.");
  });

  it("a CEO block without a report asks for nothing", async () => {
    exchange();
    takeInbox("ceo");
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(lastPrompt()).not.toContain("constant exchange with");
    expect(ceoNotes()).not.toContain("waiting for your answer");
  });

  it("other units keep their own rhythm", async () => {
    exchange();
    giveOrder("sales", "x");
    await block("sales", [{ answer: unitAnswer({ next_wake_up_hours: 12 }) }]);
    expect(lastPrompt()).not.toContain("Exchange with the CEO");
    expect(parseIso(unitState("sales").next_due!).getTime()).toBeGreaterThan(addHours(unitNow(), 11).getTime());
  });
});

describe("accesses", () => {
  it("reminds resumed browser holders and the CEO that an empty list is normal", async () => {
    const profile = join(t.tmp, "browserprofile");
    mkdirSync(profile);
    vi.spyOn(rules, "signedIn", "get").mockReturnValue(profile);
    vi.spyOn(codexChromeWorld, "server").mockReturnValue({ command: "/synthetic/node", env: {} });
    vi.spyOn(codexChromeWorld, "client").mockReturnValue("/synthetic/browser/scripts/browser-client.mjs");
    forgetCodexChrome();
    t.config({ units: t.units, distributable: { browser: { Browser: profile } } });
    expect(access("sales", "Browser", true, "work")).toContain("from the next block");
    giveOrder("sales", "Work on the order.");
    await block("sales", [{ answer: unitAnswer() }, { answer: unitAnswer() }]);
    await runBlock("sales", "continue", "Continue");
    expect(lastPrompt()).toContain("An empty tab list is normal");
    t.plan({ answer: answer() }, { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    await runCeoBlock("wake_up", "Wake-up call");
    expect(lastPrompt()).toContain("An empty tab list is normal");
    vi.restoreAllMocks();
    forgetCodexChrome();
  });
  const give = (fields: Record<string, unknown> = {}) => ({ to: "Jonas", connection: "higgsfield", give: true, reason: "images for posts", ...fields });

  it("the CEO gives and takes access", async () => {
    // the CEO passes its accesses on to the units that need them
    distributable();
    t.plan({ answer: answer({ accesses: [give(), give({ connection: "JIRA" })] }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(lastPrompt()).toContain("You hand out accesses yourself");
    expect(lastPrompt()).toContain("Higgsfield, Stripe, jira");
    expect(accesses().marketing.Higgsfield.value).toBe("asdk_h");
    expect(t.told().some((s) => s.includes("Jonas (Marketing) access to Higgsfield") && s.includes("images for posts"))).toBe(true);
    expect(readInbox("marketing")[0].text).toContain("credit is money");
    giveOrder("marketing", "Make images.");
    await block("marketing", [{ answer: unitAnswer() }]);
    let args = argsOfLastCall();
    expect(args).toContain("apps.asdk_h.enabled=true");
    expect(args).not.toContain("apps.asdk_s.enabled=true"); // only what it was given
    expect(args).not.toContain("mcp_servers.jira.enabled=false");
    giveOrder("sales", "x");
    await block("sales", [{ answer: unitAnswer() }]);
    expect(argsOfLastCall()).not.toContain("apps.asdk_h.enabled=true"); // only the one unit
    expect(access("marketing", "Higgsfield", false, "finished")).toContain("no access to");
    await block("marketing", [{ answer: unitAnswer() }], "message", "x");
    args = argsOfLastCall();
    expect(args).not.toContain("apps.asdk_h.enabled=true");
  });

  it("the CEO can hand the signed-in browser to one unit", async () => {
    const profile = join(t.tmp, "browserprofile");
    t.config({ units: t.units, distributable: { browser: { "Browser with sign-ins": profile } } });
    expect(access("marketing", "browser with sign-ins", true, "Google Ads")).toContain("from the next block on");
    expect(readInbox("marketing")[0].text).toContain('connection "signed_in"'); // running conversation
    giveOrder("marketing", "Set up the ad.");
    await block("marketing", [{ answer: unitAnswer() }]);
    const args = argsOfLastCall();
    expect(args).toContain(`"${profile}"="write"`);
    expect(lastPrompt()).toContain('connection "signed_in"');
    expect(args).not.toContain(`mcp_servers.${profile}`); // no connection, only a folder
    giveOrder("sales", "x");
    await block("sales", [{ answer: unitAnswer() }]);
    expect(t.calls().at(-1)!.join(" ")).not.toContain(profile); // only the one unit
  });

  it("gives a Chrome block a private connection and keeps the credential out of commands and agent shells", async () => {
    const profile = join(t.tmp, "chrome-profile");
    mkdirSync(profile);
    const scoped = vi.spyOn(rules, "signedIn", "get").mockReturnValue(profile);
    try {
      t.units.marketing.connections = { chrome_origins: ["https://example.org"], chrome_reuse_for_order: true };
      t.config({ units: t.units, distributable: { browser: { browser: profile } } });
      access("marketing", "browser", true, "Browser test");
      giveOrder("marketing", "Check the draft.");
      await block("marketing", [{ answer: unitAnswer() }]);
      const args = argsOfLastCall();
      const token = t.env().at(-1)![CHROME_BLOCK_TOKEN];
      expect(Boolean(token)).toBe(true);
      expect(args.includes(token)).toBe(false);
      expect(args).toContain('mcp_servers.chrome_session={enabled=true,url="http://127.0.0.1:');
      expect(args).toContain(`bearer_token_env_var="${CHROME_BLOCK_TOKEN}"`);
      expect(t.calls().at(-1)!.find(s => s.startsWith("shell_environment_policy.exclude="))).toContain(CHROME_BLOCK_TOKEN);
    } finally {
      scoped.mockRestore();
    }
  });

  function studioMail(id: string, at: Date, subject: string, text: string): void {
    const stamp = at.toISOString().slice(0, 19) + ".000Z";
    writeFileSync(join(mailFiles.mailbox, `${stamp.slice(0, 19).replaceAll(":", "-")}_${id}.json`), JSON.stringify({ id,
      from: "account@example.org", to: ["studio@example.org"], created_at: stamp }));
    inbox.saveContent(id, { subject, text });
  }

  it("a unit with mailbox access reads and is woken by new mail", async () => {
    // a unit created company accounts but could not reach the confirmation mails; only the CEO read the mailbox
    t.config({ units: t.units, distributable: { mailbox: true } });
    expect(access("marketing", "company mailbox", true, "confirmations")).toContain("from the next block on");
    expect(readInbox("marketing")[0].text).toContain("Replies are written by the CEO");
    takeInbox("marketing");
    expect(due("marketing")).toBeNull();
    const nowTime = new Date();
    studioMail("m1", addHours(nowTime, -1), "Please confirm your account", "https://example.org/confirm");
    expect(due("marketing")).toEqual(["mailbox", "New mail to the studio address."]);
    expect(due("sales")).toBeNull(); // only whoever has the access
    await block("marketing", [{ answer: unitAnswer() }], "mailbox", "New mail to the studio address.");
    expect(lastPrompt()).toContain("Please confirm your account");
    expect(lastPrompt()).toContain("https://example.org/confirm");
    expect(due("marketing")).toBeNull(); // seen
    studioMail("m2", nowTime, "Second mail", "New");
    expect(due("marketing")?.[0]).toBe("mailbox");
    expect(access("marketing", "Company mailbox", false, "finished")).toContain("no access to");
    expect(due("marketing")).toBeNull();
  });

  it("new mail wakes only one unit with the mailbox, the others read it later", async () => {
    // one mail once woke four units, and each of them reported it to the CEO
    t.config({ units: t.units, distributable: { mailbox: true } });
    access("sales", "company mailbox", true, "replies");
    access("marketing", "company mailbox", true, "confirmations");
    takeInbox("sales");
    takeInbox("marketing");
    studioMail("m1", addHours(new Date(), -1), "A reply", "Thanks for the demo.");
    expect(due("sales")).toEqual(["mailbox", "New mail to the studio address."]);
    expect(due("marketing")).toBeNull();
    giveOrder("marketing", "Check the page.");
    await block("marketing", [{ answer: unitAnswer() }]);
    expect(lastPrompt()).toContain("Thanks for the demo.");
    expect(lastPrompt()).toContain("Lena (Sales) was woken for new mail");
  });

  it("a new post draft wakes the CEO once", async () => {
    // a post draft once waited two hours for the CEO's next wake-up call
    saveCeo({ next_due: isoLocal(addHours(new Date(), 1)) });
    giveOrder("marketing", "Write a post.");
    const post = { platform: "Threads", text: "A post for developers.", source: "JOURNAL.md", image: null };
    await block("marketing", [{ answer: unitAnswer({ status: "continue", posts: [post] }) }]);
    expect(ceoDue(ceoState())).toEqual(["post", "A new post draft is waiting for your decision."]);
    t.plan({ answer: answer() });
    await runCeoBlock("post", "A new post draft is waiting for your decision.");
    expect(lastPrompt()).toContain("A post for developers.");
    expect(ceoDue(ceoState())).toBeNull(); // seen: the draft is in every block until it is decided
  });

  it("the CEO cannot hand out what is not distributable", () => {
    distributable();
    expect(access("marketing", "Gmail", true, "x")).toContain("cannot pass on");
    expect(access("nobody", "Higgsfield", true, "x")).toContain("there is no unit");
    expect([accesses(), t.sent]).toEqual([{}, []]);
  });

  it("access changes are only reported when something changes", () => {
    distributable();
    access("marketing", "Higgsfield", true, "x");
    t.sent.length = 0;
    expect(access("marketing", "Higgsfield", true, "x")).toContain("already has");
    expect(access("marketing", "Stripe", false, "x")).toContain("does not have");
    expect(t.sent).toEqual([]);
  });

  it("a fixed access from the configuration cannot be taken by the CEO", () => {
    t.units.finance = { active: true, person: "Clara", title: "Finance", memory: join(t.tmp, "b_finance"),
      connections: { apps: { Stripe: "asdk_s" } } };
    distributable();
    expect(access("finance", "Stripe", false, "x")).toContain("permanently from the configuration");
    expect(accesses()).toEqual({});
  });
});

describe("Telegram and the leading CEO", () => {
  beforeEach(() => {
    Object.assign(telegram, { state: t.tmp, ceo: true });
    wire();
  });

  it("the company command shows who does what", async () => {
    giveOrder("sales", "Use partner programs and directories.");
    deliver("sales", "marketing", "Need a profile text.");
    const text = (await handle({ text: "/firma", chat: { id: 1 } }))!;
    for (const part of ["Quota", "Lena (Sales)", "Use partner programs", "sales → marketing"]) expect(text).toContain(part);
    expect(founderMessages()).toEqual([]);
  });

  it("the status lists the units", () => {
    expect(statusText()).toContain("Lena (Sales)");
  });

  it("the daily overview is sent once in the evening", async () => {
    unitSettings.digestHour = 0;
    await digestIfDue();
    await digestIfDue();
    expect(t.told().filter((s) => s.startsWith("Company today")).length).toBe(1);
  });

  it("a leading CEO writes only its memory", async () => {
    t.config({ ceo_does_not_build: true });
    t.plan({ answer: answer({ website: "live" }) });
    await runCeoBlock("wake_up", "Wake-up call");
    const args = t.calls()[0];
    expect(args[args.indexOf("-C") + 1]).toBe(join(t.tmp, "mem"));
    const fs = args.find((a) => a.startsWith("permissions.ceo.filesystem="))!;
    expect(fs).toContain(`"${join(t.tmp, "mem")}"="write"`);
    expect(fs).toContain(`"${join(t.tmp, "repo")}"="read"`);
    expect(args.at(-1)).toContain("You lead the company");
    expect(args.at(-1)).toContain("FOUNDER.md");
  });
});
