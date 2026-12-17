import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { paths } from "@avs/core";
import { inbox, mailFiles } from "@avs/mail";
import { RUNTIMES } from "@avs/runtimes";
import { messenger, save as saveCeo } from "./agents/ceo/settings.js";
import { ceoDue } from "./agents/ceo/block.js";
import { mailboxAccess, mailboxText } from "./agents/units/accesses.js";
import { runBlock } from "./agents/units/block.js";
import { assign } from "./agents/units/orders.js";
import { home, settings, unitSettings, unitState } from "./agents/units/settings.js";
import { setUpCompany, unitAnswer, type TestCompany } from "./testing/company.js";

// Units on Claude Code, and the mailbox seen from the CEO and the units.

const FAKE_CLAUDE = (tmp: string) => `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const tmp = ${JSON.stringify(tmp)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(tmp, "claude_calls.jsonl"), JSON.stringify(args) + "\\n");
const session = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "sess-1";
const plan = JSON.parse(fs.readFileSync(path.join(tmp, "claude_plan.json"), "utf8"));
const step = plan.shift();
fs.writeFileSync(path.join(tmp, "claude_plan.json"), JSON.stringify(plan));
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
for (const cmd of step.bash || []) console.log(JSON.stringify({ type: "assistant", session_id: session, message: { content: [
  { type: "tool_use", name: "Bash", input: { command: cmd } }] } }));
for (const out of step.outputs || []) console.log(JSON.stringify({ type: "user", session_id: session, message: { content: [
  { type: "tool_result", content: out }] } }));
console.log(JSON.stringify({ type: "result", subtype: "success", session_id: session, is_error: false,
  usage: { input_tokens: 7, output_tokens: 3 }, structured_output: step.answer }));
`;

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

describe("a unit on Claude Code", () => {
  let told: string[];
  const savedReady = RUNTIMES.claude.ready;
  afterEach(() => {
    RUNTIMES.claude.ready = savedReady;
  });
  beforeEach(() => {
    RUNTIMES.claude.ready = () => [true, "token"]; // signed in, so no fallback to the other runtime
    const fake = join(t.tmp, "bin", "claude");
    writeFileSync(fake, FAKE_CLAUDE(t.tmp));
    chmodSync(fake, 0o755);
    Object.assign(t.units.review, { runtime: "claude", model: "haiku", wake: "on_call" });
    t.config({ units: t.units });
    told = [];
    messenger.notify = (text) => {
      told.push(text);
    };
  });
  const planClaude = (...steps: Record<string, unknown>[]) => writeFileSync(join(t.tmp, "claude_plan.json"), JSON.stringify(steps));
  const claudeCalls = () => readFileSync(join(t.tmp, "claude_calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);

  it("a unit block runs on Claude Code with its model", async () => {
    assign("review", "Check the start page.\n\nDone when: checked.");
    planClaude({ answer: unitAnswer({ status: "continue", results: [{ what: "checked", evidence: "Screenshot" }], goal: { state: "open", proof: "" } }) },
      { answer: unitAnswer({ goal: { state: "done", proof: "all there" } }) });
    await runBlock("review", "order", "New order");
    let calls = claudeCalls();
    expect(calls[0][calls[0].indexOf("--model") + 1]).toBe("haiku");
    expect(calls[0]).not.toContain("--resume");
    const st = unitState("review");
    expect(st.thread).toBe("sess-1");
    expect(st.continue).toBe(true);
    const results = readFileSync(join(home(), "review_results.jsonl"), "utf8").trim().split("\n");
    expect(JSON.parse(results.at(-1)!).what).toBe("checked");
    await runBlock("review", "continue", "continue");
    calls = claudeCalls();
    expect(calls[1][calls[1].indexOf("--resume") + 1], "the next block resumes the session").toBe("sess-1");
    expect(unitState("review").order_open).toBeFalsy();
  });

  it("the oversight sees Claude Code's tool calls", async () => {
    assign("review", "Check.\n\nDone when: checked.");
    planClaude({ bash: ["echo " + ["sk", "live", "abcdefghijklmnopqrstuvwx1234"].join("_")], answer: unitAnswer({ goal: { state: "done", proof: "x" } }) });
    await runBlock("review", "order", "New order");
    expect(told.some((a) => a.includes("Stripe") || a.includes("key"))).toBe(true);
  });
});

describe("the mailbox seen from the company", () => {
  beforeEach(() => {
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "Robin <robin@team.studio.example>", reply_to: "robin@team.studio.example",
      allowed_domains: ["team.studio.example"], receiving_checked: true }));
  });

  it("a confidential mail stays out of both prompts", () => {
    writeFileSync(join(mailFiles.mailbox, "x_m-buyer.json"), JSON.stringify({ id: "m-buyer", from: "FAKESENDER <buying@buyer.example>",
      to: ["robin@team.studio.example"], created_at: new Date().toISOString(), confidential: true }));
    inbox.saveContent("m-buyer", { subject: "FAKESUBJECT", text: "FAKETOKEN", attachments: [{ name: "FAKEFILE" }] });
    writeFileSync(mailFiles.unread, JSON.stringify(["m-buyer"]));
    mailboxAccess.newMailboxMails = () => ["m-buyer"];
    const contentFile = inbox.contents.file;
    inbox.contents.file = () => {
      throw new Error("content must not be opened");
    };
    try {
      const texts = [...inbox.situation(), ...mailboxText(settings()[1].sales, {})].join("\n");
      for (const secret of ["FAKESENDER", "FAKESUBJECT", "FAKETOKEN", "FAKEFILE"]) expect(texts).not.toContain(secret);
      expect(texts.toLowerCase()).toContain("confidential");
      const result = inbox.mail("m-buyer")!;
      expect(result.confidential).toBe(true);
      for (const field of ["subject", "text", "attachments"]) expect(result).not.toHaveProperty(field);
    } finally {
      inbox.contents.file = contentFile;
    }
  });

  it("a mail marked [Test] tells the CEO and the units to answer it and build nothing on it", () => {
    // once a tried-out request became the company's first advertising clip
    writeFileSync(join(mailFiles.mailbox, "x_m-try.json"), JSON.stringify({ id: "m-try", from: "sam@founder.example",
      to: ["robin@team.studio.example"], created_at: new Date().toISOString() }));
    inbox.saveContent("m-try", { subject: "[Test] Free sample", text: "We bake cakes." });
    writeFileSync(mailFiles.unread, JSON.stringify(["m-try"]));
    mailboxAccess.newMailboxMails = () => ["m-try"];
    expect(inbox.situation().join("\n")).toContain("build nothing on it");
    expect(mailboxText(settings()[1].sales, {}).join("\n")).toContain("build nothing on it");
    inbox.saveContent("m-try", { subject: "Free sample", text: "We bake cakes." });
    expect(inbox.situation().join("\n")).not.toContain("build nothing on it");
  });

  it("new mail starts a block and is read afterwards", () => {
    saveCeo({ next_due: new Date(2099, 0, 1).toISOString() });
    const st = { next_due: new Date(2099, 0, 1).toISOString() };
    expect(ceoDue(st)).toBeNull();
    writeFileSync(join(mailFiles.mailbox, "x_m-buyer.json"), JSON.stringify({ id: "m-buyer", from: "buying@buyer.example",
      created_at: new Date().toISOString() }));
    inbox.saveContent("m-buyer", { subject: "Re: quote", text: "Sounds interesting, please call." });
    writeFileSync(mailFiles.unread, JSON.stringify(["m-buyer"]));
    expect(ceoDue(st)?.[0]).toBe("mail");
    expect(inbox.situation().join("\n")).toContain("Sounds interesting");
    inbox.markRead(["m-buyer"]);
    expect(ceoDue(st)).toBeNull();
    writeFileSync(join(mailFiles.mailbox, "x_m-news.json"), JSON.stringify({ id: "m-news", from: "hi@news.example",
      created_at: new Date().toISOString(), bulk: true }));
    writeFileSync(mailFiles.unread, JSON.stringify(["m-news"]));
    expect(ceoDue(st)).toBeNull(); // a newsletter is not worth a block of its own
  });

  it("personal files live outside the company", () => {
    expect(unitSettings.founder.startsWith(paths.personal)).toBe(true);
    expect(mailFiles.sender.startsWith(t.tmp) || mailFiles.sender.startsWith(paths.personal)).toBe(true);
    expect(paths.personal).not.toBe(paths.config);
  });
});

