import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addHours, isoLocal, strftime } from "@avs/core";
import { ceoDue } from "../ceo/block.js";
import { save as saveCeo, state as ceoState } from "../ceo/settings.js";
import { answer as _answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { runBlock, unitDue, unitRunner } from "./block.js";
import { deliver, readInbox } from "./messages.js";
import { assign, order, writeOrder } from "./orders.js";
import { companyText, dailyOverview } from "./overview.js";
import { quota } from "./quota.js";
import { recoverUnits, tick } from "./service.js";
import { saveUnit, settings, todayCounts, unitState } from "./settings.js";

// Stops, reports, limits, the quota and the units' loop.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

const v = (name: string) => settings()[1][name];
const due = (name: string) => unitDue(name, v(name), unitState(name));
async function block(name: string, steps: Record<string, unknown>[], kind = "order", trigger = "New order"): Promise<void> {
  t.plan(...steps);
  await runBlock(name, kind, trigger);
}
const giveOrder = (name = "sales", text = "Use partner programs and directories.") => expect(assign(name, text)).toContain("Your order is with");
const notesOf = (name: string) => (unitState(name).notes ?? []).join(" ");

function setQuota(percent: number): void {
  const day = join(t.tmp, "sessions", strftime(new Date(), "%Y/%m/%d"));
  mkdirSync(day, { recursive: true });
  const line = { timestamp: new Date(Date.now() - 60_000).toISOString(), type: "event_msg", payload: { type: "token_count",
    rate_limits: { primary: { used_percent: percent, resets_at: Math.trunc(Date.now() / 1000) + 3600 } } } };
  writeFileSync(join(day, "rollout-q-00000000-0000-0000-0000-00000000000f.jsonl"), JSON.stringify(line) + "\n");
  if (existsSync(join(t.tmp, "quota.json"))) unlinkSync(join(t.tmp, "quota.json"));
}

describe("stops, reports, limits", () => {
  it("messages mask keys", () => {
    deliver("sales", "ceo", "Key sk_test_" + "a".repeat(24));
    expect(readInbox("ceo")[0].text).not.toContain("sk_test_");
  });

  it("the founder's activity caps the pause a unit chose after its block", async () => {
    const units = { ...t.units, marketing: { ...t.units.marketing, self_directed: true } };
    t.config({ night_rest: false, units });
    // a block for a message: afterwards the level may wake the unit early (after an empty wake-up call it rests)
    await block("marketing", [{ answer: unitAnswer({ next_wake_up_hours: 24 }) }], "message", "New message from sales.");
    expect(due("marketing")).toBeNull();
    const st = unitState("marketing");
    st.last_end = isoLocal(addHours(new Date(), -3));
    saveUnit("marketing", st);
    expect(due("marketing"), "calm: the unit's own 24 hours count").toBeNull();
    t.config({ night_rest: false, units, activity: "active" });
    expect(due("marketing")?.[0]).toBe("wake_up");
    await block("marketing", [{ answer: unitAnswer({ next_wake_up_hours: 24 }) }], "wake_up", "Wake-up call.");
    expect(t.calls().at(-1)!.at(-1)).toContain("at the latest 2 hours after your block");
    // a unit in a strand gets its prompt from the frame, with the same note
    t.config({ night_rest: false, activity: "full", units: { ...units, marketing: { ...units.marketing, strand: "marketing" } } });
    await block("marketing", [{ answer: unitAnswer({ next_wake_up_hours: 24 }) }], "wake_up", "Wake-up call.");
    expect(t.calls().at(-1)!.at(-1)).toContain("You work on your own from your role and your weekly goal"); // the frame's text
    expect(t.calls().at(-1)!.at(-1)).toContain("at the latest 30 minutes after your block");
  });

  it("a stop halts the unit until a new order", async () => {
    giveOrder();
    await block("sales", [{ calls: ["await tools.mcp__codex_apps__microsoft_outlook_email_delete_contact({})"], sleep: 30 }]);
    expect(unitState("sales").stopped).toContain("Outlook");
    expect(t.sent.some((s) => s.includes("stopped Lena (Sales)"))).toBe(true);
    expect(due("sales")).toBeNull();
    giveOrder("sales", "Go on, but delete nothing in Outlook.");
    expect(due("sales")?.[0]).toBe("order");
  });

  it("a stop halts only that unit", async () => {
    giveOrder();
    giveOrder("marketing", "Write posts.");
    await block("sales", [{ calls: ["await tools.mcp__codex_apps__microsoft_outlook_email_delete_contact({})"], sleep: 30 }]);
    expect(due("sales")).toBeNull();
    expect(due("marketing")?.[0]).toBe("order");
    expect(ceoState().stopped).toBeUndefined();
  });

  it("an outward action goes to the daily overview, not to Telegram", async () => {
    giveOrder();
    await block("sales", [{ calls: ["await tools.mcp__codex_apps__microsoft_outlook_email_send_email({to:'a@b.de'})"], answer: unitAnswer(), sleep: 1 }]);
    expect(t.sent.some((s) => s.includes("Outlook") || s.includes("Mail"))).toBe(false);
    const overview = await dailyOverview();
    expect(overview).toContain("Lena (Sales)");
    expect(overview).toContain("Outlook");
  });

  it("idle blocks end after two", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue" }) }]);
    expect(due("sales")?.[0]).toBe("continue");
    await block("sales", [{ answer: unitAnswer({ status: "continue" }) }], "continue", "continue");
    expect(unitState("sales").continue).toBe(false);
    expect(notesOf("sales")).toContain("no result");
  });

  it("a result counts as progress", async () => {
    giveOrder();
    for (let i = 0; i < 3; i++) {
      await block("sales", [{ answer: unitAnswer({ status: "continue", results: [{ what: "Entry", evidence: "https://x" }] }) }]);
    }
    expect(unitState("sales").continue).toBe(true);
    expect(unitState("sales").results).toBe(3);
  });

  it("the daily block limit holds", async () => {
    t.units.sales.blocks_per_day = 1;
    t.config({ units: t.units });
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue", pipeline: [{ id: "normi-hls", name: "N", source: "https://example.org/job",
      contact_way: "form", allowed_because: "invites", status: "qualified", next_step: "x", due: strftime(new Date(), "%Y-%m-%d"), note: "found",
      evidence: null }] }) }]);
    expect(unitState("sales").continue).toBe(true);
    expect(due("sales")).toBeNull();
  });

  it("the reserve keeps blocks for orders and messages", () => {
    // a unit once used up its blocks after ten minutes by continuing
    t.units.sales.blocks_per_day = 4; // reserve: 1 block
    t.config({ units: t.units });
    giveOrder();
    writeOrder("sales", { ...order("sales"), new: false });
    const st = unitState("sales");
    st.continue = true;
    todayCounts(st).blocks = 3;
    saveUnit("sales", st);
    expect(due("sales")).toBeNull();
    deliver("ceo", "sales", "Please answer the inquiry.", true);
    expect(due("sales")?.[0]).toBe("message");
  });

  it("the daily minutes limit holds for product", () => {
    giveOrder("product", "Build.");
    const st = unitState("product");
    todayCounts(st).minutes = 120;
    saveUnit("product", st);
    expect(due("product")).toBeNull();
  });

  it("a pause and an inactive CEO stop the units too", () => {
    giveOrder();
    writeFileSync(join(t.tmp, "PAUSE"), "x");
    expect(due("sales")).toBeNull();
    unlinkSync(join(t.tmp, "PAUSE"));
    t.config({ active: false });
    expect(due("sales")).toBeNull();
  });

  it("a failed block keeps its messages and retries later", async () => {
    giveOrder();
    deliver("ceo", "sales", "Reply to Northwind.");
    await block("sales", [{ exit: 1 }]);
    expect(readInbox("sales")[0].text).toContain("Reply to Northwind.");
    expect(unitState("sales").retry_after).toBeDefined();
    expect(due("sales")).toBeNull();
  });
});

describe("quota", () => {
  it("the quota brake pauses by threshold and tells the founder once", () => {
    for (const n of ["sales", "product", "ventures"]) giveOrder(n, "x");
    setQuota(50);
    expect(due("ventures")?.[0]).toBe("order");
    setQuota(65);
    expect(due("ventures")).toBeNull();
    expect(due("ventures")).toBeNull();
    expect(t.sent.filter((s) => s.includes("Milo")).length).toBe(1);
    expect(due("product")?.[0]).toBe("order");
    setQuota(80);
    expect(due("product")).toBeNull();
    expect(due("sales")?.[0]).toBe("order");
    setQuota(92);
    expect(due("sales")?.[0]).toBe("order"); // without its own limit no pause below 100 %
    setQuota(100);
    expect(due("sales")).toBeNull();
    expect(companyText()).toContain("paused because of the quota");
  });

  it("the quota brake keeps the CEO for the founder and mail only", () => {
    saveCeo({ next_due: isoLocal(addHours(new Date(), -1)) });
    setQuota(50);
    expect(ceoDue(ceoState())?.[0]).toBe("wake_up");
    setQuota(92);
    expect(ceoDue(ceoState())?.[0]).toBe("wake_up"); // the CEO pauses only when nothing works any more
    setQuota(100);
    expect(ceoDue(ceoState())).toBeNull();
    t.writeFounder("What's the status?");
    expect(ceoDue(ceoState())?.[0]).toBe("founder");
  });

  it("an unknown quota does not stop work", () => {
    expect(quota().percent).toBe(0);
  });

  it("an expired quota window counts as empty", () => {
    setQuota(95);
    expect(quota().percent).toBe(95);
    const cached = JSON.parse(readFileSync(join(t.tmp, "quota.json"), "utf8"));
    cached.reset = Date.now() / 1000 - 10;
    writeFileSync(join(t.tmp, "quota.json"), JSON.stringify(cached));
    expect(quota().percent).toBe(0);
  });
});

describe("the units' loop", () => {
  const savedRunner = { ...unitRunner };
  afterEach(() => Object.assign(unitRunner, savedRunner));

  it("at most three units run, and priority decides", async () => {
    for (const n of Object.keys(t.units)) giveOrder(n, "x");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    unitRunner.runBlock = () => gate;
    const running = new Map<string, Promise<void>>();
    tick(running);
    expect([...running.keys()].sort()).toEqual(["marketing", "product", "sales"]);
    tick(running);
    expect([...running.keys()].sort()).toEqual(["marketing", "product", "sales"]);
    release();
    await Promise.all(running.values());
  });

  it("a new order goes before continuing", async () => {
    // continuing units once took every place while units with a new order waited
    for (const n of Object.keys(t.units)) giveOrder(n, "x");
    for (const n of ["sales", "marketing", "product"]) {
      writeOrder(n, { ...order(n), new: false });
      const st = unitState(n);
      st.continue = true;
      saveUnit(n, st);
    }
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    unitRunner.runBlock = () => gate;
    const running = new Map<string, Promise<void>>();
    tick(running);
    expect([...running.keys()].sort()).toEqual(["review", "sales", "ventures"]);
    release();
    await Promise.all(running.values());
  });

  it("a restart mid-block returns the taken messages", async () => {
    // a restart once aborted a block, and five requests were lost
    giveOrder("review", "x");
    deliver("shell", "review", "Approval f1", true);
    t.plan({ answer: unitAnswer(), sleep: 1 });
    const running = runBlock("review", "order", "New order");
    let current = unitState("review").block;
    for (let i = 0; i < 100 && !current; i++) {
      await new Promise((r) => setTimeout(r, 50));
      current = unitState("review").block;
    }
    expect(readInbox("review")).toEqual([]);
    await running;
    const st = unitState("review");
    st.block = current; // state in the middle of a block, as if the shell restarted right there
    saveUnit("review", st);
    recoverUnits();
    expect(readInbox("review").map((m) => m.text)).toEqual(["Approval f1"]);
  });

  it("a restart logs the end of a block whose child already exited", () => {
    saveUnit("review", { block: { id: "x-block", pid: 999999, start: isoLocal(new Date()) } });
    recoverUnits();
    expect(t.logs).toContain("Unit review, Block x-block aborted (restart)");
    expect(unitState("review")).not.toHaveProperty("block");
  });
});

describe("no pre-check", () => {
  it("a mail goes out directly without review", async () => {
    giveOrder();
    const mail = { to: "customer@company.de", subject: "Your inquiry", text: "Thanks", in_reply_to: null, first_contact: null };
    await block("sales", [{ answer: unitAnswer({ mails: [mail] }) }]);
    expect(t.mails).toEqual([mail]);
    expect(readInbox("review")).toEqual([]);
    expect(await dailyOverview()).toContain("customer@company.de");
  });

  it("without a reviewer nothing gets stuck", async () => {
    t.units.review.active = false;
    t.config({ units: t.units });
    giveOrder();
    const mail = { to: "k@f.de", subject: "x", text: "y", in_reply_to: null, first_contact: null };
    await block("sales", [{ answer: unitAnswer({ mails: [mail] }) }]);
    expect(t.mails).toEqual([mail]);
  });

  it("only allowed fields work", async () => {
    giveOrder("ventures", "x");
    const mail = { to: "k@f.de", subject: "x", text: "y", in_reply_to: null, first_contact: null };
    await block("ventures", [{ answer: unitAnswer({ mails: [mail], website: "live", posts: [{ platform: "X", text: "t", source: "q", image: null }] }) }]);
    const notes = notesOf("ventures");
    for (const text of ["are sent by sales", "is published by marketing", "are written by marketing"]) expect(notes).toContain(text);
    expect(t.mails).toEqual([]);
  });
});

void _answer;
