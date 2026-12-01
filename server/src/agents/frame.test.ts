import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { latestRun, setUpCompany, unitAnswer, type TestCompany } from "../testing/company.js";
import { runBlock } from "./units/block.js";
import { assign } from "./units/orders.js";
import { unitState } from "./units/settings.js";

// One frame for all strands.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
  Object.assign(t.units.sales, { strand: "sales", outside_actions: true, self_directed: true });
  t.units.marketing.strand = "marketing";
  t.config({ units: t.units });
});
afterEach(() => t.restore());

async function block(name: string, step: Record<string, unknown>, kind = "order", trigger = "New order"): Promise<void> {
  t.plan(step);
  await runBlock(name, kind, trigger);
}

describe("frame", () => {
  it("sales gets the English frame with its own fields", async () => {
    assign("sales", "Find three restaurants.\n\nDone when: three leads.");
    await block("sales", { answer: unitAnswer({ goal: { state: "open", proof: "" } }) });
    const run = latestRun(t.tmp, "sales");
    const prompt = readFileSync(join(run, "prompt.md"), "utf8");
    expect(prompt).toContain("You are Lena, Sales at");
    expect(prompt).toContain("- mails: mails to send");
    expect(prompt).toContain("- pipeline: entries of the sales pipeline");
    expect(prompt).toContain("Your order is only done when you have reached people");
    expect(prompt).not.toContain("- posts:");
    expect(prompt).not.toContain("Robin");
    const schema = JSON.parse(readFileSync(join(run, "schema.json"), "utf8"));
    expect(new Set(schema.required)).toEqual(new Set(["status", "goal", "next_wake_up_hours", "messages", "results", "requests", "answers", "close_requests", "human_help", "founder_task", "mails", "pipeline",
      "outside_actions"]));
  });

  it("own work without an order in English", async () => {
    unitState("sales");
    await block("sales", { answer: unitAnswer({ status: "waiting" }) }, "wake_up", "Wake-up call");
    const prompt = readFileSync(join(latestRun(t.tmp, "sales"), "prompt.md"), "utf8");
    expect(prompt).toContain("You have no open order. You work on your own");
    expect(prompt).toContain("next_wake_up_hours: when a wake-up makes sense again");
  });

  it("marketing answers posts but not mails", async () => {
    assign("marketing", "Write a post.\n\nDone when: drafted.");
    await block("marketing", { answer: unitAnswer({ goal: { state: "open", proof: "" } }) });
    const schema = JSON.parse(readFileSync(join(latestRun(t.tmp, "marketing"), "schema.json"), "utf8"));
    expect(schema.required).toContain("posts");
    expect(schema.required).toContain("website");
    expect(schema.required).not.toContain("mails");
  });

  it("a browser confirmation before a public reply comes from the CEO, never as a founder task", async () => {
    assign("marketing", "Answer a question on Threads.\n\nDone when: answered.");
    await block("marketing", { answer: unitAnswer({ goal: { state: "open", proof: "" } }) });
    const run = latestRun(t.tmp, "marketing");
    const prompt = readFileSync(join(run, "prompt.md"), "utf8");
    expect(prompt).toContain("A confirmation the browser asks for before you post, reply or comment in public from the company's own "
      + "accounts comes from the CEO");
    expect(prompt).toContain("It is never a founder_task.");
    const schema = JSON.parse(readFileSync(join(run, "schema.json"), "utf8"));
    expect(schema.properties.founder_task.description).toContain("Never for a yes, an approval or a confirmation the browser asks for "
      + "before a public post, reply or comment: the CEO gives those.");
  });
});
