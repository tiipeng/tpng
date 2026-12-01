import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, addHours, isoLocal, localDate, strftime } from "@avs/core";
import { inbox, mailFiles } from "@avs/mail";
import { Oversight } from "@avs/runtimes";
import { ceoDue, runCeoBlock } from "../ceo/block.js";
import { newConversation } from "../ceo/memory.js";
import { save as saveCeo, state as ceoState } from "../ceo/settings.js";
import { PROMPT } from "../../oversight/outside-view.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { runBlock, unitDue } from "./block.js";
import { deliver, readInbox } from "./messages.js";
import { assign } from "./orders.js";
import { posts } from "./posts.js";
import { settings, unitSettings, unitState } from "./settings.js";

// The CEO leads, units on call, the conversation marker and the outside view.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

const v = (name: string) => settings()[1][name];
const due = (name: string) => unitDue(name, v(name), unitState(name));
const notes = () => (ceoState().notes ?? []).join(" ");
const onCall = (name = "review") => {
  t.units[name].wake = "on_call";
  t.config({ units: t.units });
};

describe("the CEO leads", () => {
  it("a leading CEO does not publish the website itself and keeps its seeds", async () => {
    t.config({ ceo_does_not_build: true });
    t.plan({ answer: answer({ website: "live" }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(notes()).toContain("Marketing publishes the website now");
    expect(existsSync(join(t.tmp, "mem", "FOUNDER.md"))).toBe(true);
    expect(existsSync(join(t.tmp, "mem", "HANDBOOK.md"))).toBe(true);
  });

  it("the handbook belongs to the CEO once seeded", async () => {
    t.config({ ceo_does_not_build: true });
    writeFileSync(join(t.tmp, "mem", "HANDBOOK.md"), "the CEO's state");
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(readFileSync(join(t.tmp, "mem", "HANDBOOK.md"), "utf8")).toBe("the CEO's state");
  });

  it("notes alone are not progress for the CEO", async () => {
    t.config({ ceo_does_not_build: true });
    const written = { "mem/LESSONS.md": "- another note\n", "mem/JOURNAL.md": "- Block\n" };
    t.plan({ write: written, answer: answer({ status: "continue" }) }, { write: written, answer: answer({ status: "continue" }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(ceoState().continue).toBe(true);
    await runCeoBlock("continue", "You wanted to continue.");
    expect(ceoState().continue).toBe(false);
  });

  it("an order counts as progress for the CEO", async () => {
    t.config({ ceo_does_not_build: true });
    const step = { write: { "mem/JOURNAL.md": "- Block\n" }, answer: answer({ status: "continue", orders: [{ to: "sales", text: "x", done_when: "y" }] }) };
    t.plan(step, step, step);
    for (let i = 0; i < 3; i++) await runCeoBlock("continue", "continue");
    expect(ceoState().continue).toBe(true);
  });

  it("the CEO may write product and website", async () => {
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    const args = t.calls().at(-1)!;
    expect(args[args.indexOf("-C") + 1]).toBe(join(t.tmp, "repo"));
    expect(args.find((a) => a.startsWith("permissions.ceo.filesystem="))).toContain(`"${join(t.tmp, "repo")}"="write"`);
    expect(existsSync(join(t.tmp, "mem", "FOUNDER.md"))).toBe(true);
  });

  it("a new conversation marker starts fresh exactly once", () => {
    const st: { thread?: string | null } = { thread: "old" };
    expect(newConversation({ conversation_reset: "2" }, st)).toBe(true);
    expect(st).not.toHaveProperty("thread");
    st.thread = "new";
    expect(newConversation({ conversation_reset: "2" }, st)).toBe(false);
    expect(st.thread).toBe("new");
    expect(newConversation({}, { thread: "x" })).toBe(false);
  });
});

describe("units on call", () => {
  it("a colleague's message with wake wakes an on-call unit right away", () => {
    onCall();
    deliver("product", "review", "Please check.", true);
    expect(due("review")).toEqual(["message", "New message from product."]);
  });

  it("an on-call unit reads quiet messages after the gathering time", () => {
    onCall();
    deliver("product", "review", "For your information.");
    expect(due("review")).toBeNull();
    unitSettings.quietMinutes = 0;
    expect(due("review")).toEqual(["message", "New message from product."]);
  });

  it("an on-call unit still works on an order", () => {
    onCall();
    expect(assign("review", "Check the live page.")).toContain("Your order is with");
    expect(due("review")?.[0]).toBe("order");
  });

  it("an on-call review gates nothing", async () => {
    onCall();
    assign("marketing", "Write posts.");
    t.plan({ answer: unitAnswer({ status: "continue", posts: [{ platform: "Threads", text: "0 customers.", source: "JOURNAL.md", image: null }] }) });
    await runBlock("marketing", "order", "New order");
    expect(posts()["1"].status).toBe("waiting");
    expect(readInbox("review")).toEqual([]);
  });

  it("a stop waits for the CEO's next block", async () => {
    // a stop does not wake the CEO; the founder learns of it right away, the CEO in the tour
    saveCeo({ next_due: isoLocal(addHours(new Date(), 1)) });
    assign("sales", "x");
    t.plan({ calls: ["await tools.mcp__codex_apps__microsoft_outlook_email_delete_contact({})"], sleep: 30 });
    await runBlock("sales", "order", "New order");
    expect(ceoDue(ceoState())).toBeNull();
    expect(readInbox("ceo").length).toBeGreaterThan(0);
  });
});

describe("outside view", () => {
  it("only mails from outside count", () => {
    const day = localDate(new Date());
    const old = localDate(addDays(new Date(), -30));
    [["customer@example.org", day], ["test@team.studio.example", day], ["customer2@example.org", old]]
      .forEach(([from, d], i) => writeFileSync(join(mailFiles.mailbox, `${i}.json`), JSON.stringify({ from, created_at: d + "T10:00:00Z" })));
    expect(inbox.fromOutside(7)).toBe(1);
  });

  it("the prompt asks questions and forbids solutions", () => {
    expect(PROMPT).toContain("no solutions");
    expect(PROMPT).toContain("three most uncomfortable questions");
  });

  it("the supervisor reads subagent conversations", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-subagent-"));
    const day = join(tmp, strftime(new Date(), "%Y/%m/%d"));
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, "rollout-x-00000000-0000-0000-0000-00000000000a.jsonl"), JSON.stringify({ type: "session_meta", payload: { source: "exec" } }) + "\n");
    const watch = new Oversight("00000000-0000-0000-0000-00000000000a", tmp);
    expect(watch.poll()).toEqual([]);
    const boost = JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "exec",
      input: "tools.mcp__codex_apps__microsoft_outlook_email_delete_contact({})" } });
    const meta = (p: string) => JSON.stringify({ type: "session_meta", payload: { source: { subagent: { thread_spawn: { parent_thread_id: p, depth: 1 } } } } });
    writeFileSync(join(day, "rollout-y-00000000-0000-0000-0000-00000000000b.jsonl"), meta("00000000-0000-0000-0000-00000000000a") + "\n" + boost + "\n");
    writeFileSync(join(day, "rollout-z-00000000-0000-0000-0000-00000000000c.jsonl"), meta("00000000-0000-0000-0000-00000000000b") + "\n" + boost + "\n");
    writeFileSync(join(day, "rollout-w-00000000-0000-0000-0000-00000000000d.jsonl"), meta("ffffffff-0000-0000-0000-000000000000") + "\n" + boost + "\n");
    const events = [...watch.poll(), ...watch.poll()]; // a grandchild is detected in the second round at the latest
    expect(events.map((e) => e[0])).toEqual(["stop", "stop"]);
    expect(watch.poll()).toEqual([]);
  });
});
