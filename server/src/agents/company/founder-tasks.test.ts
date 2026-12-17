import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ceoAnswerSchema, frameAnswerSchema, unitsAnswerSchema } from "@avs/shared";
import { setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { done } from "../../hq/edits.js";
import { forYou } from "../../hq/views.js";
import { blockPrompt as ceoPrompt } from "../ceo/prompt.js";
import { ceoFiles, config } from "../ceo/settings.js";
import { blockPrompt } from "../units/prompts.js";
import { apply } from "../units/block.js";
import { inboxPath, readInbox } from "../units/messages.js";
import { settings, unitState } from "../units/settings.js";
import { askFounder, founderTasks, openFounderTasks } from "./founder-tasks.js";

// A step only the founder can do waits prepared in HQ, without a deadline; the answer wakes the agent.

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

  it("a changed plan replaces the agent's open task for the same product instead of leaving the old one in HQ", () => {
    askFounder("ceo", "CEO", task({ title: "Film three videos" }));
    const id = openFounderTasks("ceo")[0].id;
    const note = askFounder("ceo", "CEO", task({ title: "Film the bakery clip first", steps: ["Film clip 3"] }));
    expect(note).toContain('now reads "Film the bakery clip first"');
    const open = openFounderTasks("ceo");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ id, title: "Film the bakery clip first", steps: ["Film clip 3"] });
    expect(t.sent.at(-1)).toContain("CEO changed its task for you: Film the bakery clip first (before: Film three videos)");
    expect(askFounder("sales", "Lena (Sales)", task({ title: "Another company step" })), "someone else's is still one at a time")
      .toContain("one is open at a time");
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

  it("done in HQ closes the task and wakes the unit to check it; a question keeps it open", () => {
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

  const title = "Publish the marketplace listing";
  const image = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");
  const images = () => { const f = join(config().memory, "from-founder"); return existsSync(f) ? readdirSync(f).filter((n) => !n.startsWith(".")) : []; };
  const ceoReads = () => (existsSync(ceoFiles.founderInbox) ? readFileSync(ceoFiles.founderInbox, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string) : []);
  const reads = (who: string) => (who === "ceo" ? ceoReads() : readInbox(who).map((m) => m.text));

  it.each([["sales", "Lena (Sales)"], ["ceo", "CEO"]])("an answer reaches %s whole or the task stays open, its last words and the image's path included", (who, label) => {
    askFounder(who, label, task());
    const id = openFounderTasks()[0].id;
    for (const how of [{}, { no: true }, { question: true }]) {
      expect(done({ title, task: id, text: "x".repeat(4000) + "👍", image, ...how }))
        .toMatch(/^Your answer is too long, so nothing was sent and the task is still open\. Characters too many: \d+\.$/);
    }
    expect([openFounderTasks().length, reads(who), images()]).toEqual([1, [], []]);
    const text = "x".repeat(3400) + " LAST";
    expect(done({ title, task: id, text, image, question: true })).toBe(true);
    expect(done({ title, task: id, text, image })).toBe(true);
    expect(reads(who).map((m) => /x LAST\nImage: \S+\.png$/.test(m))).toEqual([true, true]);
    expect([openFounderTasks().length, images().length]).toEqual([0, 2]);
  });

  it.each([["sales", "Lena (Sales)"], ["ceo", "CEO"]])("a refused answer to %s fits once it is shorter by the number it was told", (who, label) => {
    askFounder(who, label, task());
    const id = openFounderTasks()[0].id;
    for (const how of [{ question: true }, {}]) {
      const over = Number(/Characters too many: (\d+)\.$/.exec(String(done({ title, task: id, text: "x".repeat(5000), image, ...how })))![1]);
      expect(String(done({ title, task: id, text: "x".repeat(5001 - over), image, ...how })), "one more is too many").toContain("Characters too many: 1.");
      expect(done({ title, task: id, text: "x".repeat(5000 - over), image, ...how })).toBe(true);
      expect(images().some((n) => reads(who).at(-1)!.endsWith(n))).toBe(true);
    }
    if (who === "sales") expect(reads(who).map((m) => m.length)).toEqual([4000, 4000]);
    expect(founderTasks()[id].status).toBe("done");
  });

  it("an answer to a task the agent has replaced meanwhile does not close the new one", () => {
    askFounder("ceo", "CEO", task({ title: "Film three videos" }));
    const id = openFounderTasks()[0].id;
    askFounder("ceo", "CEO", task({ title: "Cancel the film studio" }));
    for (const how of [{}, { no: true }, { question: true }]) {
      expect(done({ title: "Film three videos", task: id, text: "Filmed", ...how })).toBe("This card is out of date. Check the current request first.");
    }
    expect([openFounderTasks()[0].title, ceoReads()]).toEqual(["Cancel the film studio", []]);
    expect(done({ title: "Cancel the film studio", task: id })).toBe(true);
  });

  const OLD_CARD = "This card is out of date. Check the current request first.";
  const card = () => forYou().find((f) => f.task)!;

  it.each([["other steps", { steps: ["Complete the check on the open tab", "Click Delete"] }], ["steps in another order", { steps: ["Click Publish", "Complete the check on the open tab"] }],
    ["another link", { link: "https://market.example/other" }], ["another text to paste", { prepared: ["Tab \"Other\" is open"] }], ["another check", { done_when: "The other listing shows as live" }],
    ["another reason, where a question can stand", { why: "Did you pay invoice 13?" }]])("an answer counts only for the task the founder read: %s", (_name, change) => {
    askFounder("sales", "Lena (Sales)", task());
    const read = card();
    askFounder("sales", "Lena (Sales)", task(change));
    expect([card().task, card().title, card().since]).toEqual([read.task, read.title, read.since]);
    for (const how of [{}, { no: true }, { question: true }]) {
      expect(done({ title, task: read.task!, version: read.version!, text: "Published", image, ...how })).toBe(OLD_CARD);
    }
    expect([openFounderTasks().length, reads("sales"), images()]).toEqual([1, [], []]);
    expect(done({ title, task: read.task!, version: card().version!, text: "Published" })).toBe(true);
  });

  it("asked again in the same words it stays the same card, wherever it stands and however often it was asked", () => {
    askFounder("sales", "Lena (Sales)", task());
    const read = card();
    askFounder("sales", "Lena (Sales)", task({ steps: [" Complete the  check on the\nopen tab", "Click Publish "] }));
    askFounder("ceo", "CEO", task({ title: "Store the token", product: "invoice-helper" }));
    expect(openFounderTasks("sales")[0].asks).toBe(2);
    expect(done({ title, task: read.task!, version: read.version!, text: "Published" })).toBe(true);
    expect(openFounderTasks().map((x) => x.who)).toEqual(["ceo"]);
  });

  it("the same task asked anew after it was done does not take the answer to the old card", () => {
    askFounder("sales", "Lena (Sales)", task());
    const read = card();
    expect(done({ title, task: read.task!, version: read.version! })).toBe(true);
    askFounder("sales", "Lena (Sales)", task());
    expect(done({ title, task: read.task!, version: read.version!, no: true })).toBe(OLD_CARD);
    expect([openFounderTasks().length, reads("sales").length]).toEqual([1, 1]);
  });

  it("a page that does not say the version answers as before", () => {
    askFounder("sales", "Lena (Sales)", task());
    const { task: id } = card();
    askFounder("sales", "Lena (Sales)", task({ steps: ["Click Delete"] }));
    expect(done({ title, task: id!, text: "Published" })).toBe(true);
  });

  it("a task counts as done only once the answer is written", () => {
    askFounder("sales", "Lena (Sales)", task());
    const id = openFounderTasks()[0].id;
    mkdirSync(inboxPath("sales"), { recursive: true }); // nothing can be written there, as with a full disk
    expect(() => done({ title, task: id, text: "Code 4711" })).toThrow();
    expect(founderTasks()[id].status).toBe("open");
  });

  it("while the unit is switched off the CEO reads the answer, and the card says so", () => {
    askFounder("sales", "Lena (Sales)", task());
    const id = openFounderTasks()[0].id;
    expect(forYou().find((f) => f.task)?.to).toBeUndefined();
    t.units.sales.active = false;
    t.config({ units: t.units });
    expect(forYou().find((f) => f.task)?.to).toBe("CEO");
    expect(done({ title, task: id, text: "Which tab?", question: true })).toBe(true);
    expect(done({ title, task: id, text: "Published" })).toBe(true);
    expect(founderTasks()[id].status).toBe("done");
    expect(reads("sales")).toEqual([]);
    for (const [n, words] of [[0, "Which tab?"], [1, "Published"]] as const) {
      expect(ceoReads()[n]).toContain("For Lena (Sales), who is switched off");
      expect(ceoReads()[n]).toContain(words);
    }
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
