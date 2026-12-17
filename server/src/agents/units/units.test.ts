import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, addHours, gitLines, instance, isoLocal, localDate, paths, today, writeJson } from "@avs/core";
import { mailFiles } from "@avs/mail";
import { runCeoBlock, ceoDue } from "../ceo/block.js";
import { config, save as saveCeo, state as ceoState } from "../ceo/settings.js";
import { serviceLog } from "../impact.js";
import { createProject, plans, projects, takeOver } from "../plans.js";
import { metrics, pipeline, updatePipeline, type NewEntry } from "../sales.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { agentConfig, publish } from "./prompts.js";
import { runBlock, unitDue } from "./block.js";
import { answerRequest } from "../company/requests.js";
import { allRoutines, setRoutine } from "../company/routines.js";
import { setWeeklyGoal, weeklyGoal, weeklyGoalText } from "./goals.js";
import { dropProjectNote, projectNote, setProjectRepo, setWeeklyGoalByFounder } from "../../hq/edits.js";
import { projectsView, roleFile } from "../../hq/views.js";
import { deliver, inboxPath, readInbox, takeInbox } from "./messages.js";
import { assign, buildProduct, order, queue } from "./orders.js";
import { ordersByProject, ordersPerProject, projectGoals, projectsLines, setPaused, setRank } from "../company/project-goals.js";
import { githubOf, layoutOf, repoOf } from "../company/project-folder.js";
import { deadlinesAtRisk } from "../company/deadlines.js";
import { goalMetrics } from "../ceo/answer.js";
import { effortLine, humansHistory, outsideActions, outsideLine, recordOutside } from "./outside.js";
import { openPostsText } from "./posts.js";
import { ceoSection } from "./overview.js";
import { home, saveUnit, settings, unitSettings, unitState } from "./settings.js";

// Units without a language model: the same fake codex as for the CEO.

export let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

export const v = (name: string) => settings()[1][name];
export const due = (name: string) => unitDue(name, v(name), unitState(name));
export async function block(name: string, steps: Record<string, unknown>[], kind = "order", trigger = "New order"): Promise<void> {
  t.plan(...steps);
  await runBlock(name, kind, trigger);
}
export function giveOrder(name = "sales", text = "Use partner programs and directories."): void {
  expect(assign(name, text)).toContain("Your order is with");
}
const notesOf = (name: string) => (unitState(name).notes ?? []).join(" ");
const lastCall = () => t.calls().at(-1)!;
const lastPrompt = () => lastCall().at(-1)!;
const ceoInbox = () => readInbox("ceo");

export function entry(fields: Partial<NewEntry> = {}): NewEntry {
  return { id: "normi-hls", name: "NORMI HLS-Technik", source: "https://example.org/job", contact_way: "partner form https://example.org/partner",
    allowed_because: "invites partnerships", status: "qualified", next_step: "submit partner form", due: today(), note: "found",
    evidence: null, ...fields };
}

describe("orders", () => {
  it("a unit waits for its first order from the CEO", async () => {
    expect(due("sales")).toBeNull();
    t.plan({ answer: answer({ orders: [{ to: "sales", text: "Find partner programs.", done_when: "A partner is fixed." }] }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect((ceoState().notes ?? []).join(" ")).toContain("Your order is with Lena");
    expect(order("sales").text).toBe("Find partner programs.\n\nDone when: A partner is fixed.");
    expect(due("sales")?.[0]).toBe("order");
  });

  it("a plan for a new product creates its project folder", async () => {
    // the company should create, build and market a new idea itself
    const root = join(t.tmp, "projects");
    const fresh = { product: "Screenshot pack", goal: "First purchase", milestones: [
      { nr: 1, what: "Build", done_when: "buyable", who: "Ben", status: "running", evidence: "" }] };
    t.plan({ answer: answer({ plan: fresh }) });
    await runCeoBlock("wake_up", "Wake-up call");
    const folder = join(root, "screenshot-pack");
    expect(existsSync(join(folder, ".git"))).toBe(true);
    expect(readFileSync(join(folder, "README.md"), "utf8")).toContain("Screenshot pack");
    expect(t.told().at(-1)).toContain("started a new product: Screenshot pack");
    expect((ceoState().notes ?? []).join(" ")).toContain(`created the project folder ${folder}`);
    const a = agentConfig(config(), { ...v("product"), projects: true });
    expect(a.write_dirs).toContain(join(folder, ".git"));
    expect(agentConfig(config(), v("sales")).write_dirs).not.toContain(folder);
  });

  it("a plan that names a product by its folder is for that product", async () => {
    // an AI employee works in the first product's folder and may call it by the folder's name in its first plan
    const folder = config().work_folder;
    await takeOver({ product: basename(folder), goal: "Three posts a week", milestones: [
      { nr: 1, what: "Drafts", done_when: "in HQ", who: "CEO", status: "open", evidence: "" }] });
    expect(Object.keys(projects())).toEqual([config().product]);
    expect(plans()[config().product].goal).toBe("Three posts a week");
  });

  it("products with the same slug get separate project folders", async () => {
    const plan = { product: "Demo Package", goal: "First goal", milestones: [
      { nr: 1, what: "Build", done_when: "visible", who: "Ben", status: "open", evidence: "" }] };
    const other = { ...plan, product: "Demo-Package", goal: "Second goal" };
    await takeOver(plan);
    await takeOver(other);
    const all = projects();
    const [first, second] = [plan, other].map((p) => all[p.product]);
    expect(first).not.toBe(second);
    expect(readFileSync(join(first, "README.md"), "utf8")).toContain("First goal");
    expect(readFileSync(join(second, "README.md"), "utf8")).toContain("Second goal");
    expect(existsSync(join(second, ".git"))).toBe(true);
    await takeOver(other);
    expect(projects()).toEqual(all);
    void createProject;
  });

  it("without a domain of its own a project names no address", async () => {
    const saved = instance.values;
    instance.values = { ...saved, domain: "" };
    try {
      await takeOver({ product: "Candle Box", goal: "First sale", milestones: [
        { nr: 1, what: "Build", done_when: "visible", who: "CEO", status: "open", evidence: "" }] });
      const folder = projects()["Candle Box"];
      const readme = readFileSync(join(folder, "README.md"), "utf8");
      expect(readme).toContain("no domain of its own");
      expect(readme).not.toMatch(/https:\/\/[\w-]+\.:|@\./);
      expect(existsSync(serviceLog()) ? readFileSync(serviceLog(), "utf8") : "").not.toContain("address not created");
    } finally {
      instance.values = saved;
    }
  });

  it("the post decision asks whether a stranger would stop", () => {
    writeFileSync(join(home(), "posts.json"), JSON.stringify({ 1: { status: "waiting", platform: "Threads", source: "marketing", text: "x" } }));
    expect(openPostsText(config()).join(" ")).toContain("would a stranger stop for this?");
  });

  it("an inactive unit takes no order", () => {
    t.units.ventures.active = false;
    t.config({ units: t.units });
    expect(assign("ventures", "x")).toContain("not active");
    expect(order("ventures")).toEqual({});
    expect(assign("nobody-here", "x")).toContain("not active");
  });

  it("units can be addressed by first name or title", () => {
    expect(assign("lena", "x")).toContain("Your order is with Lena");
    expect(assign("Jonas (Marketing)", "x")).toContain("Your order is with Jonas");
    expect(deliver("ceo", "Greta", "y")[0]).toBe(true);
    expect(readInbox("review")[0].to).toBe("review");
    expect(assign("nobody", "x")).toContain("sales, marketing");
    expect(deliver("sales", "nobody", "x")[1]).toContain("Possible: ceo, sales");
  });

  it("a block works in its own folder with its own means and role file", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer() }]);
    const args = t.calls()[0];
    expect(args[args.indexOf("-C") + 1]).toBe(join(t.tmp, "b_sales"));
    expect(args[args.indexOf("--output-schema") + 1].endsWith("units.schema.json")).toBe(true);
    expect(args).toContain("features.multi_agent=false");
    const fs = args.find((a) => a.startsWith("permissions.ceo.filesystem="))!;
    expect(fs).toContain(`"${join(t.tmp, "b_sales")}"="write"`);
    expect(fs).not.toContain(`"${join(t.tmp, "repo")}"="write"`); // product read only
    expect(fs).not.toContain(`"${join(t.tmp, "mem")}"="write"`); // the CEO's memory read only
    const means = args.join(" ");
    expect(means).toContain("apps._default.enabled=false");
    expect(means).toContain("apps.connector_outlook.enabled=true");
    expect(means).not.toContain("apps.asdk_stripe.enabled=true"); // only what the unit needs
    const prompt = args.at(-1)!;
    for (const text of ["Lena (Sales)", "# Sales", "HANDBOOK.md", "FOUNDER.md", "New order"]) expect(prompt).toContain(text);
    expect(prompt).not.toContain("{founder}");
    expect(readFileSync(join(t.tmp, "b_sales", "ORDER.md"), "utf8")).toContain("Use partner programs");
    for (const name of ["PIPELINE.json", "FOUNDER.md", "GOAL.md"]) expect(existsSync(join(t.tmp, "b_sales", name))).toBe(true);
    expect(unitState("sales").thread).toBe("thread-1");
    expect(unitState("sales").orders_done).toBe(1);
    expect(unitDue("sales", v("sales"), unitState("sales"))).toBeNull(); // waits until the wake-up call
  });

  it("a resumed conversation receives the current role after it changes", async () => {
    unitSettings.roles = join(t.tmp, "test-roles");
    mkdirSync(unitSettings.roles);
    const role = join(unitSettings.roles, "sales.md");
    writeFileSync(role, "# Sales\nOriginal instruction for {founder}.\n");
    giveOrder();
    await block("sales", [{ answer: unitAnswer() }]);
    expect(unitState("sales").thread).toBe("thread-1");
    writeFileSync(role, "# Sales\nUpdated instruction for {founder}.\n");
    await block("sales", [{ answer: unitAnswer() }], "message", "New message");
    expect(lastCall()).toContain("resume");
    expect(lastPrompt()).toContain("Updated instruction for ");
    expect(lastPrompt()).not.toContain("{founder}");
    expect(lastPrompt()).not.toContain("Original instruction");
  });

  it("a unit with a repository may write there and gets test keys only if granted", async () => {
    t.units.product.test_keys = true;
    t.config({ units: t.units, test_keys: { WEB_KEY: { service: "avs-test", account: "avs" } } });
    t.keys["avs-test"] = "sk_test_abc";
    giveOrder("product", "Build the smallest offer.");
    await block("product", [{ answer: unitAnswer() }]);
    const args = t.calls()[0];
    expect(args[args.indexOf("-C") + 1]).toBe(join(t.tmp, "repo"));
    expect(args.find((a) => a.startsWith("permissions.ceo.filesystem="))).toContain(`"${join(t.tmp, "repo")}"="write"`);
    expect(t.env()[0].WEB_KEY).toBe("sk_test_abc");
    giveOrder("ventures", "Assess ideas.");
    await block("ventures", [{ answer: unitAnswer() }]);
    expect(t.env()[1]).not.toHaveProperty("WEB_KEY");
  });

  it("a unit with a paid key is told when the budget in GOAL.md is used up and the shell holds the key back", async () => {
    t.units.product.test_keys = true;
    t.config({ units: t.units, test_keys: { VIDEO_KEY: { service: "avs-video", account: "avs", paid: true } } });
    t.keys["avs-video"] = "video-secret";
    giveOrder("product", "Make the test scene.");
    await block("product", [{ answer: unitAnswer() }]);
    expect(t.env()[0].VIDEO_KEY).toBe("video-secret");
    expect(lastPrompt()).toContain("Paid keys as environment variables");
    recordOutside("Product", "Reported: clips", "entry", 100); // the example company's budget: 100 € a month
    giveOrder("product", "Make the next scene.");
    await block("product", [{ answer: unitAnswer() }]);
    expect(t.env()[1]).not.toHaveProperty("VIDEO_KEY");
    expect(lastPrompt()).toContain("Paid key VIDEO_KEY is held back: this month's budget of 100 € is used up");
  });

  it("a unit with a paid app loses it once the budget in GOAL.md is used up", async () => {
    t.units.product.connections = { apps: { Video: "asdk_video" } };
    t.config({ units: t.units, paid_apps: { Video: "asdk_video" } });
    giveOrder("product", "Make the test scene.");
    await block("product", [{ answer: unitAnswer() }]);
    expect(t.calls()[0].join(" ")).toContain("apps.asdk_video.enabled=true");
    expect(lastPrompt()).toContain("Paid connections (real money from the monthly budget in GOAL.md): Video.");
    recordOutside("Product", "Reported: clips", "entry", 100); // the example company's budget: 100 € a month
    giveOrder("product", "Make the next scene.");
    await block("product", [{ answer: unitAnswer() }]);
    expect(t.calls()[1].join(" ")).not.toContain("apps.asdk_video.enabled=true");
    expect(lastPrompt()).toContain("Paid connection Video is held back: this month's budget of 100 € is used up");
  });
});

describe("projects with their own goals", () => {
  const clips = { product: "Clip series", goal: "Ten clips online", milestones: [
    { nr: 1, what: "Film", done_when: "online", who: "Jonas", status: "open", evidence: "" }] };

  it("an order for a lower-ranked project waits behind the open one and starts when that one ends", async () => {
    // one side order for a video replaced marketing's work on the product the founder had put first
    await takeOver(clips);
    expect(projectGoals().map((p) => [p.name, p.rank, p.ranked])).toEqual([["Invoice helper", 1, false], ["Clip series", 2, false]]);
    expect(assign("sales", "Talk to buyers.", { serves: "Invoice helper" })).toContain("Your order is with");
    expect(assign("sales", "Film a bakery clip.", { serves: "clip-series" })).toContain("waits in its queue");
    expect(order("sales").text).toBe("Talk to buyers.");
    expect(assign("sales", "Bake.", { serves: "Bakery" }), "no order outside the projects").toContain("is none of your projects");
    await block("sales", [{ answer: unitAnswer({ status: "continue" }) }]);
    expect(readFileSync(join(v("sales").memory as string, "ORDER.md"), "utf8")).toContain("Project: Invoice helper");
    await block("sales", [{ answer: unitAnswer({ results: [{ what: "Two buyers answered.", evidence: "mail 12" }] }) }], "continue", "x");
    expect(ceoInbox().at(-1)!.text).toContain("Next from its queue: the order for Clip series (rank 2)");
    expect(order("sales")).toMatchObject({ text: "Film a bakery clip.", serves: "Clip series", new: true });
    expect(ordersPerProject()).toEqual({ "Invoice helper": 1, "Clip series": 1 });
  });

  it("the founder's rank decides: a better-ranked order pushes the open one into the queue", async () => {
    await takeOver(clips);
    expect(setRank("Clip series", 1)).toBe(true);
    expect(projectGoals().map((p) => [p.name, p.rank, p.ranked])).toEqual([["Clip series", 1, true], ["Invoice helper", 2, true]]);
    expect(assign("sales", "Talk to buyers.", { serves: "Invoice helper" })).toContain("Your order is with");
    expect(assign("sales", "Film the first clip.", { serves: "Clip series" })).toContain("Its order for Invoice helper (rank 2) waits");
    expect(order("sales").text).toBe("Film the first clip.");
    expect(queue("sales").map((j) => j.serves)).toEqual(["Invoice helper"]);
    expect(setPaused("Invoice helper", true)).toBe(true);
    expect(assign("product", "Fix the page.", { serves: "Invoice helper" })).toContain("the founder paused Invoice helper");
  });

  it("a unit keeps what it makes for a project in that project's folder, which stays out of git", async () => {
    // the founder found a project's reel, texts and contacts spread over the units' own folders and its folder empty
    await takeOver(clips);
    const folder = projects()["Clip series"];
    const mine = join(folder, "team", "sales");
    expect(agentConfig(config(), v("sales")).write_dirs).toContain(mine);
    expect(agentConfig(config(), v("sales")).write_dirs).not.toContain(folder);
    expect(readFileSync(join(folder, ".git", "info", "exclude"), "utf8")).toContain("/team/");
    writeFileSync(join(mine, "buyers.md"), "- a buyer\n");
    expect(gitLines(folder, "status", "--porcelain"), "contacts and drafts never reach a repository").toEqual([]);
    expect(layoutOf(folder, Date.now() + 120_000)).toContainEqual({ path: "team/sales", files: 1 });
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue" }) }]);
    expect(lastPrompt()).toContain(`Clip series: ${mine}`);
    expect(projectsLines().join("\n")).toContain(`Folder: ${folder}, the team's files for it in team/<unit>/`);
  });

  it("HQ counts a project's orders per unit, and those that named no project", async () => {
    await takeOver(clips);
    assign("sales", "Talk to buyers.", { serves: "Invoice helper" });
    assign("marketing", "Film the first clip.", { serves: "Clip series" });
    deliver("ceo", "marketing", "Order: Post the clip.");
    expect(ordersByProject()).toEqual({ "Invoice helper": { sales: 1 }, "Clip series": { marketing: 1 }, "": { marketing: 1 } });
    expect(ordersPerProject()).toEqual({ "Invoice helper": 1, "Clip series": 1 });
  });

  it("the founder links a project to its repository on GitHub; a folder without a remote gets it as origin", async () => {
    await takeOver(clips);
    const folder = projects()["Clip series"];
    expect(setProjectRepo({ name: "Clip series", repo: "https://example.org/acme/clips" }), "only GitHub").toBeNull();
    expect(setProjectRepo({ name: "Nothing", repo: "https://github.com/acme/clips" })).toBeNull();
    expect(setProjectRepo({ name: "Clip series", repo: "https://github.com/acme/clips.git" })).toBe(true);
    expect(projectGoals().find((p) => p.name === "Clip series")?.repo).toBe("https://github.com/acme/clips");
    expect(gitLines(folder, "remote", "get-url", "origin")).toEqual(["https://github.com/acme/clips.git"]);
    expect(projectsLines().join("\n")).toContain("repository https://github.com/acme/clips");
    expect(setProjectRepo({ name: "Clip series", repo: "" })).toBe(true);
    expect(projectGoals().find((p) => p.name === "Clip series")?.repo).toBeNull();
    expect(repoOf(folder, null), "its origin still shows").toBe("https://github.com/acme/clips");
    expect(githubOf("git@github.com:acme/clips.git")).toBe("https://github.com/acme/clips");
    expect(githubOf("ssh://git@github.com/acme/clips")).toBe("https://github.com/acme/clips");
    expect(githubOf("https://gitlab.com/acme/clips")).toBeNull();
  });

  it("the founder tells the builder of a project something directly, the CEO reads along, and a kept note stays in its orders", async () => {
    await takeOver(clips);
    expect(projectNote({ name: "Bakery", to: ["marketing"], text: "Shorter clips." })).toBe("There is no such project.");
    expect(projectNote({ name: "Clip series", to: [], text: "Shorter clips." })).toBe("Choose who should read it.");
    expect(projectNote({ name: "Clip series", to: ["marketing"], text: "Shorter clips, at most 30 seconds.", keep: true })).toBe(true);
    const got = readInbox("marketing").at(-1)!;
    expect(got).toMatchObject({ source: "founder", wake: true });
    expect(got.text).toContain("about Clip series: Shorter clips, at most 30 seconds.");
    expect(ceoInbox().at(-1)!.text).toContain("wrote to");
    expect(projectsLines().join("\n")).toContain("The founder's note, holds until they take it back: Shorter clips, at most 30 seconds.");
    assign("marketing", "Film the first clip.", { serves: "Clip series" });
    mkdirSync(v("marketing").memory as string, { recursive: true });
    publish(v("marketing"));
    expect(readFileSync(join(v("marketing").memory as string, "ORDER.md"), "utf8")).toContain("- Shorter clips, at most 30 seconds.");
    const time = projectGoals().find((p) => p.name === "Clip series")!.notes[0].time;
    expect(dropProjectNote({ name: "Clip series", time })).toBe(true);
    expect(projectGoals().find((p) => p.name === "Clip series")!.notes).toEqual([]);
    expect(ceoInbox().at(-1)!.text).toContain("took back their note for Clip series");
  });

  it("a build order of the shell counts for its project in HQ and carries the founder's kept note", async () => {
    // the shell's orders name the project by its folder only: HQ showed nobody on it, and the note never reached the builder
    await takeOver(clips);
    const orderFile = () => {
      mkdirSync(v("product").memory, { recursive: true });
      publish(v("product"));
      return readFileSync(join(v("product").memory, "ORDER.md"), "utf8");
    };
    expect(projectNote({ name: "Clip series", to: [], text: "Shorter clips, at most 30 seconds.", keep: true })).toBe(true);
    expect(buildProduct("product", projects()["Clip series"])).toContain("Your order is with");
    expect(ordersByProject()).toEqual({ "Clip series": { product: 1 } });
    expect(projectsView().find((p) => p.name === "Clip series")).toMatchObject({ orders_7d: 1, team: [{ id: "product", n: 1 }] });
    expect(orderFile()).toContain("- Shorter clips, at most 30 seconds.");
    t.config({ work_folder: join(t.tmp, "repo") + "/" });
    expect(projectNote({ name: "Invoice helper", to: [], text: "Keep the original.", keep: true })).toBe(true);
    expect(buildProduct("product", join(t.tmp, "repo"))).toContain("Your order is with");
    expect(orderFile()).toContain("- Keep the original.");
    expect(orderFile(), "a note holds for its own project only").not.toContain("Shorter clips");
    expect(ordersByProject()).toEqual({ "Clip series": { product: 1 }, "Invoice helper": { product: 1 } });
  });

  it("every project's deadlines reach the CEO, and their metrics may be set", async () => {
    await takeOver(clips);
    const until = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    writeJson(join(t.tmp, "project_goals.json"), { "Clip series": { goal: "Ten clips that bring visitors", deadlines: [
      { what: "first clip online (`clips_online` at least 1)", until, metric: "clips_online" }] } });
    const lines = projectsLines().join("\n");
    expect(lines).toContain("2. Clip series (not ranked by the founder yet)");
    expect(lines).toContain("Goal: Ten clips that bring visitors");
    expect(lines).toContain("Deadline: first clip online by");
    expect(deadlinesAtRisk().map((r) => [r.project, r.metric])).toContainEqual(["Clip series", "clips_online"]);
    expect(goalMetrics().has("clips_online")).toBe(true);
  });
});

describe("pipeline", () => {
  it("takes only complete entries", async () => {
    giveOrder();
    const past = localDate(addDays(new Date(), -1));
    await block("sales", [{ answer: unitAnswer({ pipeline: [entry(), entry({ id: "without-date", due: null }), entry({ id: "old", due: past }),
      entry({ id: "reply-without-evidence", status: "replied" }), entry({ id: "Upper Case" }), entry({ id: "no-link", source: "job ad" }),
      entry({ id: "new-without-way", status: "new", contact_way: "", allowed_because: "", next_step: null, due: null })] }) }]);
    expect(Object.keys(pipeline()).sort()).toEqual(["new-without-way", "normi-hls"]);
    const notes = notesOf("sales");
    for (const reason of ["next_step and due", "in the past", "evidence", "lower-case", "link"]) expect(notes).toContain(reason);
    const k = JSON.parse(readFileSync(join(t.tmp, "b_sales", "METRICS.json"), "utf8"));
    expect([k.businesses, k.qualified, k.contacted]).toEqual([2, 1, 0]);
    // the furthest stage counts, even if the business declines later; the notes stay as history
    updatePipeline([entry({ status: "contacted", note: "form sent" })], today());
    updatePipeline([entry({ status: "rejected", note: "no need", next_step: null, due: null })], today());
    const m = metrics(pipeline(), today());
    expect([m.qualified, m.contacted, m.replies]).toEqual([1, 1, 0]);
    expect(pipeline()["normi-hls"].history?.length).toBe(3);
  });

  it("belongs to sales", async () => {
    giveOrder("marketing", "x");
    await block("marketing", [{ answer: unitAnswer({ pipeline: [entry()] }) }]);
    expect(pipeline()).toEqual({});
    expect(notesOf("marketing")).toContain("belongs to sales");
  });

  it("a due entry wakes once a day and overdue is counted", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer() }]);
    updatePipeline([entry()], today());
    const [kind, trigger] = due("sales")!;
    expect(kind).toBe("due");
    expect(trigger).toContain("NORMI");
    await block("sales", [{ answer: unitAnswer() }], kind, trigger);
    expect(t.calls()[1].at(-1)).toContain("daily report");
    expect(due("sales")).toBeNull(); // already woken today
    expect(metrics(pipeline(), localDate(addDays(new Date(), 1))).overdue).toBe(1);
  });
});

describe("messages and results", () => {
  it("a unit's message with wake wakes the CEO on call and reaches its next block once", async () => {
    t.config({ ceo_on_call: true });
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue", messages: [{ to: "ceo", text: "Northwind replied.", wake: true }] }) }]);
    expect(ceoDue(ceoState())?.[1]).toContain("sales asks you");
    t.plan({ answer: answer() }, { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    const first = t.calls()[1].at(-1)!;
    expect(first).toContain("## Your company");
    expect(first).toContain("You coordinate the strands"); // introduction the first time
    expect(first).toContain("Northwind replied.");
    expect(first).toContain("Lena (Sales)");
    expect(ceoDue(ceoState())).toBeNull();
    await runCeoBlock("wake_up", "Wake-up call");
    const second = t.calls()[2].at(-1)!;
    expect(second).toContain("## Your company");
    expect(second).not.toContain("You coordinate the strands");
    expect(second).not.toContain("Northwind replied.");
  });

  it("a report without wake does not wake the CEO on call; a request to the CEO does", async () => {
    t.config({ ceo_on_call: true });
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue", messages: [{ to: "ceo", text: "Northwind replied.", wake: false }] }) }]);
    expect(ceoDue(ceoState())).toBeNull();
    await block("sales", [{ answer: unitAnswer({ status: "continue", requests: [{ to: "ceo", text: "Confirm this public reply: Hello." }] }) }],
      "continue", "continue");
    expect(ceoDue(ceoState())?.[1]).toContain("sales asks you");
    expect(readInbox("ceo").at(-1)!.text).toContain("Request from Lena (Sales): Confirm this public reply: Hello.");
    expect((unitState("sales").notes ?? []).join(" ")).toContain("Your request is with the CEO");
  });

  it("a finished order reports to the CEO, and the block asks for depth", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue" }) }]);
    const prompt = lastPrompt();
    expect(prompt).toContain("Active work today: 0 minutes.");
    expect(prompt).toContain("is not a request for development");
    expect(prompt).toContain("This block may run up to 45 minutes");
    expect(prompt).not.toContain("blocks a day");
    await block("sales", [{ answer: unitAnswer({ results: [{ what: "Page is up.", evidence: "abc123" }] }) }]);
    const note = ceoInbox().at(-1)!.text;
    expect(note).toContain("Lena (Sales) finished the order");
    expect(note).toContain("Page is up (evidence: abc123)");
    await block("sales", [{ answer: unitAnswer() }], "message", "x");
    expect(ceoInbox().length).toBe(1); // only once per order
  });

  it("a sales order needs an outward action to be done", async () => {
    // a reasoned no is not a completion for sales and marketing
    t.units.sales.outside_actions = true;
    t.config({ units: t.units });
    const met = { state: "done", proof: "Decided with reasons: no listing for now." };
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ goal: met }) }]);
    expect(lastPrompt()).toContain("neither does a reasoned no or a report");
    const st = unitState("sales");
    expect(st.order_open && st.continue).toBe(true);
    expect(ceoInbox().some((m) => m.text.includes("finished the order"))).toBe(false);
    expect((st.notes ?? []).some((r) => r.includes("alone does not count"))).toBe(true);
    recordOutside("Lena (Sales)", "Mail to purchasing@business.example sent: inquiry answered");
    await block("sales", [{ answer: unitAnswer({ goal: met }) }], "continue", "You wanted to continue.");
    expect(ceoInbox().at(-1)!.text).toContain("finished the order");
    expect(outsideLine()).toContain("Humans reached today: 1 directly");
  });

  it("does not endlessly restart a completed answer when the required outward action is absent", async () => {
    t.units.sales.outside_actions = true;
    t.config({ units: t.units });
    giveOrder();
    const answer = unitAnswer({ status: "waiting", goal: { state: "done", proof: "Handed the result to a colleague." } });
    for (let i = 0; i < 6; i++) await block("sales", [{ answer }], "continue", "Continue.");
    expect(unitState("sales").continue).toBeFalsy();
    deliver("product", "sales", "A new message", true);
    expect(due("sales")?.[0]).toBe("message");
    takeInbox("sales");
    setRoutine("sales", "A scheduled task", "daily 00:00");
    const [id, routine] = Object.entries(allRoutines())[0];
    routine.since = isoLocal(addDays(new Date(), -2));
    writeJson(join(paths.state, "routines.json"), { [id]: routine });
    expect(due("sales")?.[0]).toBe("routine");
  });

  it("a reported browser action counts as outward", async () => {
    t.units.sales.outside_actions = true;
    t.config({ units: t.units });
    giveOrder();
    const reported = [{ what: "Sent a reply to a public request", where: "https://forum.example/request/7", evidence: "Screenshot reply.png",
      whom: "person", euro: null }];
    await block("sales", [{ answer: unitAnswer({ outside_actions: reported, goal: { state: "done", proof: "reply is there" } }) }]);
    expect(ceoInbox().at(-1)!.text).toContain("finished the order");
    expect(outsideActions("Lena (Sales)").some((e) => e.text.includes("Reported: Sent a reply to a public request"))).toBe(true);
    expect(outsideLine()).toContain("Humans reached today: 1 directly");
  });

  it("a reported spend lands in the budget and the week", async () => {
    // the founder sees in HQ what of the monthly budget is used, and the last seven days
    t.units.sales.outside_actions = true;
    t.config({ units: t.units });
    giveOrder();
    const reported = [{ what: "Ad running", where: "Google Ads", evidence: "Campaign 123", whom: "public", euro: 15 },
      { what: "post in the forum", where: "https://forum.example/7", evidence: "Link", whom: "public", euro: null }];
    await block("sales", [{ answer: unitAnswer({ outside_actions: reported, goal: { state: "done", proof: "running" } }) }]);
    expect(outsideActions("Lena (Sales)").slice(-2).map((e) => e.euro)).toEqual([15, undefined]);
    const week = humansHistory(7);
    expect(Object.keys(week).length).toBe(7);
    expect(Object.keys(week).at(-1)).toBe(today());
    expect([week[today()].public, week[today()].outside]).toEqual([2, 2]);
  });

  it("a directory entry alone does not finish a sales order", async () => {
    t.units.sales.outside_actions = true;
    t.config({ units: t.units });
    giveOrder();
    const directory = [{ what: "Directory entry submitted", where: "https://directory.example/add", evidence: "Your entry was received",
      whom: "entry", euro: null }];
    const met = { state: "done", proof: "Entry received" };
    await block("sales", [{ answer: unitAnswer({ outside_actions: directory, goal: met }) }]);
    expect(ceoInbox().some((m) => m.text.includes("finished the order"))).toBe(false);
    expect(lastPrompt()).toContain("directory entry or form alone does not count");
    const line = outsideLine();
    expect(line).toContain("Humans reached today: 0 directly, 0 publicly, 0 replies");
    expect(line).toContain("Entries and forms do not count (today 1)");
    const post = [{ what: "offer as a post in a developer community", where: "https://community.example/p/1", evidence: "link to the post",
      whom: "public", euro: null }];
    await block("sales", [{ answer: unitAnswer({ outside_actions: post, goal: met }) }], "continue", "Continue.");
    expect(ceoInbox().at(-1)!.text).toContain("finished the order");
    expect(outsideLine()).toContain("Humans reached today: 0 directly, 1 publicly");
  });

  it("the tour shows blocks next to people reached", () => {
    // the CEO sees effort and result side by side
    const nowTime = new Date();
    const old = addHours(nowTime, -30);
    const z = (d: Date, s: string) => `${isoLocal(d)} ${s}`;
    writeFileSync(serviceLog(), [z(old, "CEO block 1 (Wake-up call.)"), z(nowTime, "CEO block 2 (New message)"),
      z(nowTime, "CEO block 2 finished"), z(nowTime, "Unit sales, Block 3 (order), new conversation"), z(nowTime, "Unit sales, Block 3 finished")].join("\n"));
    recordOutside("Lena (Sales)", "Mail to purchasing@business.example sent: inquiry answered");
    const [, bs] = settings();
    const line = effortLine(["sales"], bs);
    expect(line).toContain("CEO 1 blocks; Lena (Sales) 1 blocks, 1 humans reached");
    expect(line).toContain("Replies from humans: 0, paying customers: 0");
  });

  it("only replies from people we wrote to count as answers", () => {
    const day = today();
    const mails = [["customer@example.org", "Re: Offer"], ["customer@example.org", "Re: Offer"], ["noreply@example.org", "x"],
      ["team@announce.stranger.example", "News"], ["test@team.studio.example", "y"]];
    mails.forEach(([from, subject], i) => writeFileSync(join(mailFiles.mailbox, `${i}.json`), JSON.stringify({ from, subject,
      created_at: day + "T10:00:00Z" })));
    expect(outsideLine()).toContain("0 replies from humans"); // nobody written to
    appendFileSync(mailFiles.sent, JSON.stringify({ time: day, to: "buying@example.org" }) + "\n");
    expect(outsideLine()).toContain("1 replies from humans"); // the company replies, a duplicate counts once
    recordOutside("Jonas (Marketing)", "Reported: entry (https://www.example.org/add; evidence: x)", "entry");
    expect(outsideLine()).toContain("0 replies from humans"); // the directory's confirmation
    recordOutside("Lena (Sales)", "Reported: inquiry of a business by mail (evidence: mail)", "reply");
    expect(outsideLine()).toContain("1 replies from humans"); // a reported inquiry counts
  });

  it("a sales order may still end blocked with a request", async () => {
    t.units.sales.outside_actions = true;
    t.config({ units: t.units });
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ goal: { state: "blocked", proof: "Need access to Reddit." } }) }]);
    expect(ceoInbox().at(-1)!.text).toContain("is stuck on the order");
    expect(unitState("sales").order_open).toBeFalsy();
  });

  it("an order is a goal and the shell loops until it is met", async () => {
    const open = { state: "open", proof: "" };
    const met = { state: "done", proof: "Page live: c2" };
    const st = unitState("sales");
    st.thread = "old-thread";
    saveUnit("sales", st);
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ goal: open, results: [{ what: "Draft", evidence: "c1" }] }) }]);
    expect(lastCall()).not.toContain("resume"); // one order, a new conversation
    expect(lastCall()).toContain("features.goals=false"); // Codex' own goals break the answer format
    expect(lastPrompt()).toContain("The order is your goal across all blocks");
    expect(unitState("sales").continue).toBe(true); // said "waiting", but the goal is open
    expect(due("sales")?.[0]).toBe("continue");
    await block("sales", [{ answer: unitAnswer({ status: "continue", goal: met }) }], "continue", "You wanted to continue.");
    expect(lastCall()).toContain("resume");
    expect(unitState("sales").continue).toBe(false); // goal met: done, even if the answer says "continue"
    const note = ceoInbox().at(-1)!.text;
    expect(note).toContain("finished the order");
    expect(note).toContain("Evidence: Page live: c2");
    const schema = JSON.parse(readFileSync(join(t.tmp, "runs", "sales", readFileSyncDirLast("sales"), "units.schema.json"), "utf8"));
    expect(schema.properties.goal.properties.state.enum).toEqual(["open", "later", "done", "blocked", "none"]);
  });

  it("a stuck or blocked goal tells the CEO", async () => {
    giveOrder();
    for (let i = 0; i < 2; i++) await block("sales", [{ answer: unitAnswer({ goal: { state: "open", proof: "" } }) }]);
    expect(unitState("sales").continue).toBe(false);
    expect(ceoInbox().at(-1)!.text).toContain("is stuck on the order");
    takeInbox("ceo");
    giveOrder("sales", "Second try.");
    await block("sales", [{ answer: unitAnswer({ status: "continue", goal: { state: "blocked", proof: "access missing" } }) }]);
    const note = ceoInbox().at(-1)!.text;
    expect(note).toContain("is stuck on the order");
    expect(note).toContain("access missing");
    expect(unitState("sales").continue).toBe(false);
  });

  it("waiting for a colleague's answer keeps the order open without waking the CEO, and the answer wakes the unit", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ status: "continue", goal: { state: "open", proof: "" },
      requests: [{ to: "review", text: "Please confirm the buyer mail arrived." }] }) }]);
    takeInbox("ceo");
    await block("sales", [{ answer: unitAnswer({ goal: { state: "blocked", proof: "Waiting for Greta's confirmation." } }) }], "continue", "continue");
    const st = unitState("sales");
    expect([st.order_open, st.continue]).toEqual([true, false]);
    expect(ceoInbox().filter((m) => m.text.includes("is stuck")), "the CEO is not woken").toEqual([]);
    expect((st.notes ?? []).join(" ")).toContain("stays open while you wait for the answer to r1");
    expect(answerRequest("review", "r1", "Arrived at 10:02.")).toContain("answered");
    expect(due("sales")?.[0]).toBe("message");
    // without an open request of its own the CEO hears of it as before
    await block("sales", [{ answer: unitAnswer({ goal: { state: "blocked", proof: "access missing" } }) }], "message", "Message");
    expect(ceoInbox().at(-1)!.text).toContain("is stuck on the order");
  });

  it("an idle company lets the CEO rest", () => {
    // if nobody has work, the company rests until the wake-up call or until something comes
    saveCeo({ next_due: isoLocal(addHours(new Date(), 1)) });
    expect(ceoDue(ceoState())).toBeNull();
    deliver("product", "ceo", "Done.", true);
    expect(ceoDue(ceoState())).toBeNull(); // reports wait for the tour
  });

  it("the tour shows what was delivered since the last block", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ results: [{ what: "Page is up.", evidence: "abc123" }] }) }]);
    recordOutside("Jonas (Marketing)", "Post 1 (Threads) is online");
    const st = ceoState();
    let text = ceoSection(st)!;
    expect(text).toContain("Tour");
    expect(text).toContain("Lena (Sales): Page is up (evidence: abc123).");
    expect(text).toContain("Jonas (Marketing): Post 1 (Threads) is online");
    text = ceoSection(st)!; // in the next block only what is new
    expect(text).toContain("Lena (Sales): nothing evidenced delivered.");
    expect(text).toContain("Outside actions and reported expenses: none.");
  });

  it("a wake-up call that finds nothing lets the unit rest until something comes", async () => {
    t.units.sales.self_directed = true;
    t.config({ units: t.units, activity: "full" });
    await block("sales", [{ answer: unitAnswer() }], "wake_up", "Wake-up call.");
    const st = unitState("sales");
    expect(st.rested).toBe(true);
    st.last_end = isoLocal(addHours(new Date(), -1)); // full would wake it after half an hour
    saveUnit("sales", st);
    expect(due("sales")).toBeNull();
    // a message wakes it as before, and a block for anything else ends the rest
    deliver("product", "sales", "The page is up, have a look.", true);
    expect(due("sales")?.[0]).toBe("message");
    await block("sales", [{ answer: unitAnswer() }], "message", "New message from product.");
    const after = unitState("sales");
    expect(after.rested).toBe(false);
    after.last_end = isoLocal(addHours(new Date(), -1));
    saveUnit("sales", after);
    expect(due("sales")?.[0]).toBe("wake_up");
  });

  it("an order whose rest has its time stays open and wakes the unit then", async () => {
    giveOrder();
    const before = ceoInbox().length;
    await block("sales", [{ answer: unitAnswer({ goal: { state: "later", proof: "The check is due tomorrow." }, next_wake_up_hours: 13 }) }]);
    let st = unitState("sales");
    expect([st.order_open, st.continue, ceoInbox().length]).toEqual([true, false, before]);
    expect(due("sales")).toBeNull();
    // a message in between is read, the order keeps its time
    deliver("product", "sales", "The page is up.", true);
    await block("sales", [{ answer: unitAnswer({ goal: { state: "none", proof: "" } }) }], "message", "New message from product.");
    expect(unitState("sales").order_due).toBe(st.order_due);
    st = unitState("sales");
    expect(st.order_open).toBe(true);
    st.order_due = isoLocal(addHours(new Date(), -1));
    saveUnit("sales", st);
    expect(due("sales")).toEqual(["wake_up", "The time you named for your order has come."]);
    await block("sales", [{ answer: unitAnswer({ goal: { state: "blocked", proof: "No access." } }) }], "wake_up", "x");
    expect([unitState("sales").order_open, unitState("sales").order_due]).toEqual([undefined, undefined]);
  });

  it("empty wake-up calls in a row come less and less often", async () => {
    t.units.sales.self_directed = true;
    t.config({ units: t.units });
    const pause = async (answer = {}, kind = "wake_up") => {
      await block("sales", [{ answer: unitAnswer({ next_wake_up_hours: 1, ...answer }) }], kind, "x");
      return Math.round((Date.parse(unitState("sales").next_due!) - Date.now()) / 3_600_000);
    };
    const pauses = [];
    for (let i = 0; i < 5; i++) pauses.push(await pause());
    expect(pauses).toEqual([1, 2, 4, 8, 8]);
    expect(await pause({ results: [{ what: "Page is up", evidence: "abc" }] })).toBe(1);
    await pause();
    expect(await pause()).toBe(2);
    await pause({}, "message");
    expect(await pause()).toBe(1);
  });

  it("a unit that can do nothing until something new comes sleeps through its wake-up calls", async () => {
    // once a unit woke 86 times in a week for its weekly goal while it waited for the founder's video
    t.units.sales.self_directed = true;
    t.config({ units: t.units });
    await block("sales", [{ answer: unitAnswer({ status: "asleep", next_wake_up_hours: 1 }) }], "wake_up", "x");
    const st = unitState("sales");
    st.next_due = isoLocal(addHours(new Date(), -1));
    saveUnit("sales", st);
    expect(due("sales"), "the wake-up call is due, yet it sleeps").toBeNull();
    deliver("ceo", "sales", "The founder's video is in HQ.", true);
    expect(due("sales")?.[0], "something new still wakes it").toBe("message");
    await block("sales", [{ answer: unitAnswer({ status: "waiting" }) }], "message", "x");
    expect(unitState("sales").asleep).toBe(false);
  });

  it("a self-directed unit works on its weekly goal without an order", async () => {
    t.units.sales.self_directed = true;
    t.config({ units: t.units });
    expect(due("sales")?.[0]).toBe("wake_up"); // even without an order and without a weekly goal
    expect(due("product")).toBeNull(); // not self-directed: nothing without an order
    t.plan({ answer: answer({ weekly_goals: [{ to: "sales", goal: "Three real conversations.", measured_by: "replies in the pipeline" },
      { to: "product", goal: "x", measured_by: "y" }] }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(weeklyGoalText("sales")).toContain("Three real conversations.");
    expect(weeklyGoalText("sales"), "one goal is no change").not.toContain("within a week");
    setWeeklyGoal("sales", "Five replies.", "replies");
    setWeeklyGoal("sales", "Three real conversations.", "replies in the pipeline");
    expect(weeklyGoalText("sales"), "the CEO sees how often it changed the goal").toMatch(/goal 3 within a week, the first since \d\d\.\d\d\. \d\d:\d\d/);
    expect(weeklyGoal("product")).toEqual({});
    expect((ceoState().notes ?? []).join(" ")).toContain("weekly goals exist only for sales");
    await block("sales", [{ answer: unitAnswer() }], "wake_up", due("sales")![1]);
    expect(lastPrompt()).toContain("You work on your own");
    expect(lastPrompt()).toContain("Three real conversations.");
    expect(readFileSync(join(v("sales").memory, "WEEKLY_GOAL.md"), "utf8")).toContain("Three real conversations.");
    expect(ceoSection(ceoState())).toContain("Weekly goal Lena: Three real conversations.");
    giveOrder(); // an order comes first
    expect(due("sales")?.[0]).toBe("order");
    await block("sales", [{ answer: unitAnswer() }]);
    expect(lastPrompt()).not.toContain("You work on your own");
  });

  it("the founder sets a weekly goal in HQ: the unit starts on it, the CEO keeps it for the week", async () => {
    t.units.sales.self_directed = true;
    t.config({ units: t.units });
    const st = unitState("sales");
    st.next_due = isoLocal(addHours(new Date(), 20));
    saveUnit("sales", st);
    expect(due("sales")).toBeNull(); // asleep until tomorrow
    expect(setWeeklyGoalByFounder({ unit: "product", goal: "Build faster.", measured_by: "x" }), "only self-directed units").toBeNull();
    expect(setWeeklyGoalByFounder({ unit: "sales", goal: "Find one paying customer.", measured_by: "a payment" })).toBe(true);
    expect(weeklyGoal("sales")).toMatchObject({ goal: "Find one paying customer.", measured_by: "a payment", by: "founder" });
    expect(due("sales")?.[0], "a new goal wakes a free unit").toBe("wake_up");
    expect(readInbox("ceo").at(-1)?.text).toContain("The founder set the weekly goal of Lena (Sales): Find one paying customer.");
    expect(weeklyGoalText("sales")).toContain("set by the founder");
    expect(roleFile("sales")?.weekly_goal).toMatchObject({ goal: "Find one paying customer.", by: "founder", old: false });
    expect(roleFile("product")?.weekly_goal).toBeNull();
    t.plan({ answer: answer({ weekly_goals: [{ to: "sales", goal: "Something else.", measured_by: "y" }] }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(weeklyGoal("sales").goal, "the CEO does not replace it").toBe("Find one paying customer.");
    expect((ceoState().notes ?? []).join(" ")).toContain("the founder set it on");
  });

  it("a quiet message does not wake, but reaches the CEO", async () => {
    deliver("sales", "ceo", "Three new ways qualified.");
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.calls()[0].at(-1)).toContain("Three new ways");
  });

  it("the CEO's message is restored when its block fails", async () => {
    deliver("sales", "ceo", "Important.", true);
    t.plan({ exit: 1 });
    await runCeoBlock("report", "New message");
    expect(ceoInbox().map((m) => m.text).join(" ")).toContain("Important.");
  });

  it("units talk to each other and the CEO sees it", async () => {
    giveOrder();
    await block("sales", [{ answer: unitAnswer({ messages: [{ to: "marketing", text: "OMR wants a profile text, see ORDER.md.", wake: true },
      { to: "nobody-here", text: "x", wake: false }] }) }]);
    expect(notesOf("sales")).toContain("does not exist");
    expect(due("marketing")?.[0]).toBe("message"); // even without its own order
    await block("marketing", [{ answer: unitAnswer() }], "message", "New message from sales.");
    expect(t.calls()[1].at(-1)).toContain("OMR wants a profile text");
    expect(readInbox("marketing")).toEqual([]);
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.calls()[2].at(-1)).toContain("sales → marketing: OMR wants");
  });

  it("a quiet message wakes a unit after the gathering time", () => {
    const old = isoLocal(new Date(Date.now() - (unitSettings.quietMinutes + 1) * 60_000));
    deliver("sales", "review", "Please check the evidence.");
    expect(due("review")).toBeNull();
    writeFileSync(inboxPath("review"), JSON.stringify({ time: old, source: "sales", to: "review", text: "x", wake: false }) + "\n");
    expect(due("review")?.[0]).toBe("message");
  });

  it("the pair limit stops ping-pong", () => {
    for (let i = 0; i < unitSettings.pairLimit; i++) expect(deliver("sales", "marketing", "x")[0]).toBe(true);
    const [ok, text] = deliver("sales", "marketing", "x");
    expect(ok).toBe(false);
    expect(text).toContain("daily limit");
    expect(deliver("marketing", "sales", "y")[0]).toBe(true);
  });
});

function readFileSyncDirLast(name: string): string {
  return readdirSync(join(t.tmp, "runs", name)).sort().at(-1)!;
}
