import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ceoAnswerSchema, frameAnswerSchema, unitsAnswerSchema } from "@avs/shared";
import { setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { done } from "../../hq/edits.js";
import { forYou } from "../../hq/views.js";
import { blockPrompt as ceoPrompt } from "../ceo/prompt.js";
import { ceoFiles, config } from "../ceo/settings.js";
import { blockPrompt } from "../units/prompts.js";
import { apply } from "../units/block.js";
import { readInbox } from "../units/messages.js";
import { settings, unitState } from "../units/settings.js";
import { askFounder, founderTasks, openFounderTasks } from "./founder-tasks.js";

// A step only the founder can do waits prepared in the Zentrale, without a deadline; the answer wakes the agent.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

const task = (fields: Record<string, unknown> = {}) => ({
  title: "Publish the marketplace listing",
  why: "The site asks for a human check before publishing.",
  link: "https://market.example/listing/edit",
  steps: ["Complete the check on the open tab", "Click Publish"],
  prepared: ["Tab \"Listing\" is open on the publish step"],
  done_when: "The listing shows as live",
  ...fields,
});

describe("tasks for the founder", () => {
  it("a product gets one task at most, and one company task is open at a time", () => {
    // once 35 tasks in 9 days: a way that needs the founder again and again is the wrong way
    expect(askFounder("sales", "Lena (Sales)", task({ product: "invoice-helper" }))).toContain("without a deadline");
    const id = openFounderTasks("sales")[0].id;
    expect(askFounder("marketing", "Jonas (Marketing)", task({ title: "Confirm the shop", product: "invoice-helper" })))
      .toContain("a product gets one at most");
    expect(askFounder("sales", "Lena (Sales)", task({ title: "Sign in to the bank", product: "company" }))).toContain("without a deadline");
    expect(askFounder("ceo", "CEO", task({ title: "Store the token" }))).toContain("one is open at a time");
    expect(askFounder("sales", "Lena (Sales)", task({ title: "Other product", product: "page-checker" }))).toContain("without a deadline");
    expect(founderTasks()[id].product).toBe("invoice-helper");
  });

  it("an answer hands the founder a prepared task; it shows under For you and the unit sees it as open", async () => {
    const [, bs] = settings();
    const note: string[] = [];
    await apply(config(), bs.sales, "sales", unitState("sales"), unitAnswer({ founder_task: task() }), note);
    expect(note.at(-1)).toContain("without a deadline");
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toContain("Lena (Sales) has a task for you: Publish the marketplace listing");
    const item = forYou().find((f) => f.task);
    expect(item?.from).toBe("Lena (Sales)");
    expect(item?.parts).toContainEqual(["Steps", "1. Complete the check on the open tab\n2. Click Publish"]);
    expect(item?.parts).toContainEqual(["Link", "https://market.example/listing/edit"]);
    expect(blockPrompt(bs.sales, unitState("sales"), "continue", "Order", "b1", [])).toContain("Publish the marketplace listing");
  });

  it("the same title again adds to the open task instead of a second one", () => {
    askFounder("sales", "Lena (Sales)", task());
    const note = askFounder("sales", "Lena (Sales)", task({ title: "publish the marketplace listing", why: "Still blocked." }));
    expect(note).toContain("already with the founder");
    const open = openFounderTasks("sales");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ asks: 2, why: "Still blocked." });
    expect(t.sent, "only the first one is sent").toHaveLength(1);
  });

  it("asks for a right on every key that needs it in one task, not one task per key", () => {
    for (const schema of [ceoAnswerSchema(), unitsAnswerSchema(), frameAnswerSchema()]) {
      expect(JSON.stringify(schema)).toContain("a test key's right also on the live key");
    }
  });

  it("puts a question only the founder can answer under For you, not into the CEO chat", () => {
    for (const schema of [ceoAnswerSchema(), unitsAnswerSchema(), frameAnswerSchema()]) {
      expect(JSON.stringify(schema)).toContain("a question only the founder can answer");
    }
    expect(JSON.stringify(ceoAnswerSchema())).toContain("What the founder must answer or do goes into founder_task");
  });

  it("refuses an unprepared task", () => {
    expect(askFounder("sales", "Lena (Sales)", task({ steps: [] }))).toContain("steps missing");
    expect(askFounder("sales", "Lena (Sales)", task({ steps: ["a", "b", "c", "d"] }))).toContain("at most 3 steps");
    expect(askFounder("sales", "Lena (Sales)", task({ link: "market.example" }))).toContain("web address");
    expect(openFounderTasks()).toEqual([]);
  });

  it("done in the Zentrale closes the task and wakes the unit to check it; a question keeps it open", () => {
    askFounder("sales", "Lena (Sales)", task());
    const id = openFounderTasks()[0].id;
    expect(done({ title: "Publish the marketplace listing", task: id, question: true, text: "Which tab?" })).toBe(true);
    expect(openFounderTasks()).toHaveLength(1);
    expect(done({ title: "Publish the marketplace listing", task: id, text: "Published" })).toBe(true);
    expect(founderTasks()[id].status).toBe("done");
    const inbox = readInbox("sales");
    expect(inbox.map((m) => m.wake)).toEqual([true, true]);
    expect(inbox[0].text).toContain("Which tab?");
    expect(inbox[1].text).toContain("Check yourself that it worked (The listing shows as live)");
    expect(inbox[1].text).toContain("Published");
    expect(forYou().some((f) => f.task)).toBe(false);
    expect(done({ title: "Publish the marketplace listing", task: id }), "answered once").toBe(false);
  });

  it("not possible tells the CEO not to try it itself", () => {
    askFounder("ceo", "CEO", task());
    const id = openFounderTasks()[0].id;
    expect(ceoPrompt(config(), {}, "continue", [], [], "b2")).toContain("Your tasks with the founder");
    expect(done({ title: "Publish the marketplace listing", task: id, no: true })).toBe(true);
    const inbox = readFileSync(ceoFiles.founderInbox, "utf8");
    expect(inbox).toContain("could not do your task");
    expect(inbox).toContain("Do not try it yourself");
  });
});
