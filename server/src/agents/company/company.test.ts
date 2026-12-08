import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, addHours, instance, isoLocal, paths, writeJson } from "@avs/core";
import type { CeoAnswer } from "@avs/shared";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { applyAnswer } from "../ceo/answer.js";
import { allIdeas } from "../ideas.js";
import { newProject } from "../../hq/edits.js";
import { browseFolders, intake, projectFolders } from "../../hq/intake.js";

const savedIntake = intake.home;
import { knowledgeEntries, knowledgeView, projectsView, readFile, runsView, thread } from "../../hq/views.js";
import { ceoDue } from "../ceo/block.js";
import { config, messenger, state } from "../ceo/settings.js";
import { apply, unitDue } from "../units/block.js";
import { first, UNIT } from "../../scheduler/rules.js";
import { setWeeklyGoal } from "../units/goals.js";
import { readInbox } from "../units/messages.js";
import { assign, order, runIdea } from "../units/orders.js";
import { companyLines } from "../units/prompts.js";
import { saveUnit, settings, unitNow, unitState } from "../units/settings.js";
import { configHistory, keepConfigHistory } from "./history.js";
import { commitKnowledge, ensureKnowledge, KNOWLEDGE_LIMIT, knowledgeNews, knowledgeText } from "./knowledge.js";
import { forSale, markForSale } from "./products.js";
import { allRequests, answerRequest, closeRequest, openRequest } from "./requests.js";
import { watchdogRound } from "./watchdog.js";

// How the company works together: products for sale, requests, team status, the CEO's weekly planning, the watchdog,
// shared knowledge and the history of the configuration.

let t: TestCompany;
let told: string[];
beforeEach(() => {
  t = setUpCompany(true);
  told = [];
  messenger.notify = (text) => {
    told.push(text);
  };
});
afterEach(() => t.restore());

const unit = (name: string) => settings()[1][name];

describe("products for sale", () => {
  it("sales works on its own only while requirements has accepted a product, and on the CEO's order or weekly goal always", () => {
    rmSync(join(t.tmp, "for_sale.json"));
    expect(unitDue("sales", unit("sales"), unitState("sales"))).toBeNull();
    expect(unitDue("marketing", unit("marketing"), unitState("marketing"))).not.toBe("halt"); // only sales waits
    // the CEO's weekly goal is enough too: an AI employee's helper for customer mails gets one in the first block
    t.units.sales.self_directed = true;
    t.config({ units: t.units });
    setWeeklyGoal("sales", "Answer every purchase inquiry within a day", "a draft per inquiry");
    expect(first(UNIT, "sales", unit("sales"), unitState("sales"))[2]).not.toBe("u_nothing_to_sell");
    // a business that sells without a product in tpng: the CEO's order is enough
    assign("sales", "Find customers.\n\nDone when: one pilot.");
    expect(unitDue("sales", unit("sales"), unitState("sales"))?.[0]).toBe("order");
  });

  it("an accepted product is for sale once and everyone who sells hears of it", () => {
    rmSync(join(t.tmp, "for_sale.json"));
    const folder = join(t.tmp, "projects", "club");
    writeFileSync(join(t.tmp, "projects.json"), JSON.stringify({ "Club app": folder }));
    expect(markForSale(folder)).toBe(true);
    expect(markForSale(folder)).toBe(false);
    expect(forSale()[folder].name).toBe("Club app");
    expect(readInbox("ceo").at(-1)?.text).toContain("Club app was accepted by requirements and is ready to sell");
    expect(readInbox("ceo").at(-1)?.wake).toBe(true);
    expect(readInbox("sales").at(-1)?.text).toContain("Club app is accepted and ready to sell");
    expect(told).toEqual(["Done: Club app is accepted and ready to sell."]);
  });
});

describe("requests between units", () => {
  it("a request stays open until the colleague answers it", async () => {
    expect(openRequest("marketing", "sales", "Which customers asked for a demo?")).toBe("Request r1 to Lena (Sales) is open.");
    expect(readInbox("sales").at(-1)).toMatchObject({ source: "marketing", wake: true });
    expect(companyLines(unit("sales")).join("\n")).toContain("r1 to you from Jonas (Marketing)");
    expect(companyLines(unit("marketing")).join("\n")).toContain("r1 from you to Lena (Sales)");
    expect(answerRequest("product", "r1", "x")).toContain("not a request to you");
    const st = unitState("sales");
    const note: string[] = [];
    await apply(config(), unit("sales"), "sales", st, unitAnswer({ answers: [{ id: "r1", text: "Two cafés, see the pipeline." }] }), note);
    expect(note).toEqual(["Request r1 of Jonas (Marketing) answered."]);
    expect(allRequests().r1.status).toBe("done");
    expect(readInbox("marketing").at(-1)?.text).toContain("Answer to your request r1");
    expect(companyLines(unit("marketing")).join("\n")).not.toContain("r1");
    expect(openRequest("sales", "nobody", "x")).toContain("no such active colleague");
  });

  it("a request is closed without its result: withdrawn by the asker or closed by the colleague, with the reason", async () => {
    openRequest("ventures", "sales", "If a talk comes out of the test, ask who checked the index.");
    openRequest("marketing", "sales", "Send me the first inquiry.");
    expect(closeRequest("product", "r1", "x")).toContain("not a request from or to you");
    expect(closeRequest("sales", "r1", " ")).toContain("say why");
    const note: string[] = [];
    await apply(config(), unit("sales"), "sales", unitState("sales"), unitAnswer({ close_requests: [{ id: "r1", why: "No talk came out of the test." }] }), note);
    expect(note).toEqual(["Request r1 closed; Milo (Ventures) is told why."]);
    expect(allRequests().r1).toMatchObject({ status: "closed", closed_by: "sales", why: "No talk came out of the test." });
    expect(readInbox("ventures").at(-1)?.text).toContain("Closed without a result: request r1");
    expect(closeRequest("marketing", "r2", "No longer needed.")).toContain("closed");
    expect(readInbox("sales").at(-1)?.text).toContain("Withdrawn: request r2");
    expect(closeRequest("marketing", "r2", "again")).toContain("no longer open");
    expect(companyLines(unit("sales")).join("\n")).not.toMatch(/\br[12]\b/);
  });

  it("a request open for days says how long", () => {
    openRequest("marketing", "sales", "Send me the first inquiry.");
    const all = allRequests();
    all.r1.time = isoLocal(addDays(unitNow(), -3), "minutes");
    writeJson(join(paths.state, "requests.json"), all);
    expect(companyLines(unit("sales")).join("\n")).toContain("open 3 days");
  });

  it("every block shows what the colleagues are doing and the projects with their phase", () => {
    assign("product", "Build the invoice export.\n\nDone when: it exports.");
    const lines = companyLines(unit("sales")).join("\n");
    expect(lines).toContain("## Your team now");
    expect(lines).toContain("Ben (Product): order open: Build the invoice export.");
    expect(lines).toContain("## Projects (phase: building");
    expect(lines).toMatch(/- Invoice helper: selling since \S+ · \S+ · 0 visits · sales 0/);
    expect(companyLines(unit("marketing")).join("\n")).not.toContain("## Projects"); // a unit without a strand keeps the older frame
    t.units.marketing.strand = "marketing";
    t.config({ units: t.units });
    expect(companyLines(unit("marketing")).join("\n")).toContain("## Projects"); // marketing makes products known too
  });
});

describe("the CEO conducts", () => {
  beforeEach(() => {
    t.units.sales.self_directed = true;
    t.config({ units: t.units, ceo_on_call: true });
  });

  it("once a week it plans every strand, even when it is otherwise on call", async () => {
    expect(ceoDue(state())?.[0]).toBe("week");
    const st = state();
    setWeeklyGoal("sales", "Three pilots", "signed pilots");
    await applyAnswer(config(), st, answer() as unknown as CeoAnswer, "b", "week");
    expect(ceoDue(st)).toBeNull();
  });

  it("a strand without a weekly goal wakes it once a day", async () => {
    const st = state();
    await applyAnswer(config(), st, answer() as unknown as CeoAnswer, "b", "week");
    st.goals_checked = "2031-01-01";
    expect(ceoDue(st)).toEqual(["week", "No current weekly goal for Lena (Sales): set one (field weekly_goals)."]);
  });
});

describe("the watchdog", () => {
  it("reports an open order that has not moved for a day, once", () => {
    assign("product", "Build the export.\n\nDone when: it exports.");
    const st = unitState("product");
    st.order_open = true;
    st.last_end = isoLocal(addHours(unitNow(), -25));
    saveUnit("product", st);
    expect(watchdogRound()).toEqual(["product"]);
    expect(readInbox("ceo").at(-1)?.text).toContain("Watchdog: Ben (Product) has an open order");
    expect(watchdogRound()).toEqual([]);
    const fresh = unitState("marketing");
    Object.assign(fresh, { order_open: true, last_end: isoLocal(unitNow()) });
    saveUnit("marketing", fresh);
    expect(watchdogRound()).toEqual([]);
  });
});

describe("shared knowledge and the history of the configuration", () => {
  it("the knowledge folder has an index and keeps every state", () => {
    const dir = ensureKnowledge();
    expect(dir).toBe(join(t.tmp, "knowledge")); // never the example company's folder
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("never delete what others wrote");
    writeFileSync(join(dir, "customers.md"), "- Cafés ask for demos (2031-01-01, Lena, mail 12)\n");
    commitKnowledge("Lena (Sales)", "Block 1");
    const log = spawnSync("git", ["-C", dir, "log", "--format=%an %s"], { encoding: "utf8" }).stdout;
    expect(log).toContain("Lena (Sales) Block 1");
  });

  it("every block shows what others added since the last one, and a topic file that grew too long gets a note", () => {
    const dir = ensureKnowledge();
    const day = (d: string) => `${d}.01.2031`; // an invented day of an entry
    const first = `# Customers\n\n${day("01")} · Lena, Sales. Cafés ask for demos. [mail 12]\n`;
    writeFileSync(join(dir, "customers.md"), first);
    commitKnowledge("Lena (Sales)", "Block 1");
    expect(knowledgeNews("marketing", "Jonas")).toEqual([]); // the first time: nothing old at once
    writeFileSync(join(dir, "customers.md"), first + `${day("02")} · Lena, Sales. Two cafés want prices by mail. [mail 14]\n`
      + `${day("02")} · Jonas, Marketing. A post brought three questions.\n`);
    writeFileSync(join(dir, "channels.md"), `# Channels\n\n- ${day("02")} · Milo, Research. Bakeries read the trade forum.\n`);
    commitKnowledge("Lena (Sales)", "Block 2");
    const news = knowledgeNews("marketing", "Jonas").join("\n");
    expect(news).toContain("## New in the shared knowledge since your last block");
    expect(news).toContain(`- customers.md: ${day("02")} · Lena, Sales. Two cafés want prices by mail.`);
    expect(news).toContain(`- channels.md: - ${day("02")} · Milo, Research.`);
    expect(news).not.toContain("A post brought three questions"); // own entries are not news
    expect(news).not.toContain("Cafés ask for demos"); // seen already
    expect(knowledgeNews("marketing", "Jonas")).toEqual([]); // nothing new since
    expect(knowledgeText()).not.toContain("over " + KNOWLEDGE_LIMIT);
    writeFileSync(join(dir, "customers.md"), "x".repeat(KNOWLEDGE_LIMIT + 1));
    expect(knowledgeText()).toContain(`customers.md has ${KNOWLEDGE_LIMIT + 1} characters, over ${KNOWLEDGE_LIMIT}: before you add to it, condense it`);
  });

  it("every change in config/ becomes a commit", () => {
    const config = join(t.tmp, "config");
    mkdirSync(config);
    {
      writeFileSync(join(config, "GOAL.md"), "# Goal\n");
      expect(keepConfigHistory()).toBe(true);
      expect(keepConfigHistory()).toBe(false);
      writeFileSync(join(config, "GOAL.md"), "# Goal\nMore.\n");
      expect(keepConfigHistory("Founder in HQ")).toBe(true);
      expect(configHistory().map((h) => [h.message, h.files])).toEqual([["Founder in HQ", ["GOAL.md"]],
        ["Configuration changed", ["GOAL.md"]]]);
      expect(existsSync(join(config, ".git"))).toBe(true);
    }
  });
});

describe("projects come into the company", () => {
  beforeEach(() => {
    t.units.requirements = { active: true, person: "Ida", title: "Requirements", memory: join(t.tmp, "b_requirements"), projects: true, priority: 3 };
    t.config({ units: t.units });
  });

  it("an existing folder waits for the CEO's assessment, then requirements takes it in", async () => {
    intake.home = () => t.tmp;
    const folder = join(t.tmp, "my-app");
    mkdirSync(folder);
    try {
      expect(newProject({ title: "Club app", text: "The club app I started.", folder })).toBe(true);
      const [id, idea] = Object.entries(allIdeas())[0];
      expect([idea.existing, idea.project, idea.source]).toEqual([true, folder, "founder"]);
      expect(readInbox("ceo").at(-1)?.text).toContain(`New idea from the founder for the founder: Club app (id ${id})`);
      expect(newProject({ title: "Club app 2", text: "again", folder }), "a folder only once").toBe("This folder is already a project of the company.");
      expect(await runIdea(id)).toContain("Ida (Requirements) starts");
      expect(order("requirements").text).toContain(`The founder brought an existing project into the company: ${folder}`);
      expect(order("requirements").plan_for).toBe("product");
      expect(JSON.parse(readFileSync(join(t.tmp, "projects.json"), "utf8"))["Club app"]).toBe(folder);
    } finally {
      intake.home = savedIntake;
    }
  });

  it("a new project is an idea from the founder; folders outside the home folder or inside AVS are refused", () => {
    expect(newProject({ title: "Menu translator", text: "Menus for tourists." })).toBe(true);
    expect(Object.values(allIdeas())[0]).toMatchObject({ title: "Menu translator", status: "new", source: "founder" });
    expect(newProject({ title: "x", text: "y" })).toBe("A name and what it is are needed.");
    for (const folder of ["/etc", homedir(), paths.code]) {
      expect(newProject({ title: "Other", text: "z", folder }), folder).toContain("cannot be a project");
    }
    expect(newProject({ title: "Other", text: "z", folder: join(t.tmp, "missing") })).toContain("There is no folder");
  });

  it("the folder browser walks the home folder of the company's computer, and nothing outside it", () => {
    intake.home = () => t.tmp;
    const home = t.tmp;
    mkdirSync(join(t.tmp, "code", "shop"), { recursive: true });
    mkdirSync(join(t.tmp, ".secret"), { recursive: true });
    symlinkSync("/etc", join(t.tmp, "code", "out"));
    try {
      const top = browseFolders()!;
      expect(top).toMatchObject({ path: home, parent: null, allowed: false });
      expect(top.folders.map((f) => f.name)).toContain("code");
      expect(top.folders.map((f) => f.name)).not.toContain(".secret");
      const code = browseFolders(join(t.tmp, "code"))!;
      expect(code).toMatchObject({ parent: home, allowed: true, folders: [{ name: "shop", path: join(home, "code", "shop"), allowed: true }] });
      expect(browseFolders("/etc")).toBeNull();
      expect(browseFolders(join(t.tmp, "code", "out"))).toBeNull(); // a link out of the home folder
      expect(browseFolders(join(t.tmp, "..", ".."))).toBeNull();
      expect(browseFolders(join(t.tmp, "missing"))).toBeNull();
    } finally {
      intake.home = savedIntake;
    }
  });

  it("a bare folder name is a folder in the company's projects folder, and the form offers those folders", () => {
    intake.home = () => t.tmp;
    const base = join(t.tmp, "company-projects");
    for (const n of ["club-app", "menu", ".hidden"]) mkdirSync(join(base, n), { recursive: true });
    const saved = instance.values;
    instance.values = { ...saved, folders: { ...saved.folders, company_projects: base } };
    try {
      expect(projectFolders()).toEqual([join(base, "club-app"), join(base, "menu")]);
      expect(newProject({ title: "Club app", text: "The club app I started.", folder: "club-app" })).toBe(true);
      expect(Object.values(allIdeas())[0].project).toBe(join(base, "club-app"));
      expect(projectFolders(), "a folder that is a project already is not offered").toEqual([join(base, "menu")]);
    } finally {
      instance.values = saved;
      intake.home = savedIntake;
    }
  });

  it("the thread of a unit shows its order, messages and results in order", async () => {
    assign("sales", "Find two pilots.\n\nDone when: two pilots.");
    openRequest("marketing", "sales", "Who asked for a demo?");
    const st = unitState("sales");
    await apply(config(), unit("sales"), "sales", st, unitAnswer({ results: [{ what: "Pilot list", evidence: "units/sales/PILOTS.md" }] }), []);
    const th = thread("sales")!;
    expect(th.open).toBe(true);
    expect((th.items as { kind: string }[]).map((i) => i.kind)).toEqual(["order", "received", "result"]);
    expect(thread("nobody")).toBeNull();
  });
});

describe("what HQ shows about projects, knowledge and blocks", () => {
  it("projects with their stage, progress and sale", () => {
    const club = join(t.tmp, "projects", "club");
    const app = join(t.tmp, "elsewhere", "app");
    mkdirSync(join(club, "docs"), { recursive: true });
    mkdirSync(app, { recursive: true });
    writeFileSync(join(club, "docs", "STORIES.md"), "# Build plan\nAccepted: no\n\n## M1 Core\nReviewed: yes (today)\n### S-001 A\nStatus: done\n"
      + "## M2 More\nReviewed: no\n### S-002 B\nStatus: todo\n");
    writeFileSync(join(t.tmp, "projects.json"), JSON.stringify({ "Club app": club, "My app": app }));
    const [c, a] = projectsView() as Record<string, unknown>[];
    expect(c).toMatchObject({ name: "Club app", phase: "building", step: "being built", done: 1, stories: 2, reviewed: 1, milestones: 2, for_sale: null });
    expect(String(c.page)).toContain("https://club.");
    expect(a).toMatchObject({ name: "My app", phase: "building", step: "brief being written", page: null, plan: null });
    // the first product, which the founder named when setting up, is a project too, though the shell did not create it
    expect(projectsView().map((p) => p.folder)).toEqual([club, app, config().work_folder]);
    markForSale(club);
    expect(projectsView()[0]).toMatchObject({ phase: "selling", step: "for sale" });
    expect((projectsView()[0] as { for_sale: string | null }).for_sale).toBeTruthy();
    expect(readFile(join(app, "missing.md"))).toBeNull();
    writeFileSync(join(app, "NOTES.md"), "# Notes\n");
    expect(readFile(join(app, "NOTES.md"))?.text).toBe("# Notes"); // projects outside the company folder can be opened too
  });

  it("the files of the shared knowledge, newest first, and they open", () => {
    const dir = ensureKnowledge();
    writeFileSync(join(dir, "customers.md"), "# Customers\n\n- Cafés ask for demos\n");
    const files = knowledgeView() as { name: string; line: string; path: string }[];
    expect(files.map((f) => f.name).sort()).toEqual(["README.md", "customers.md"]);
    expect(files.find((f) => f.name === "customers.md")?.line).toBe("- Cafés ask for demos");
    expect(readFile("knowledge/customers.md")?.name).toBe("customers.md");
  });

  it("a knowledge topic has a title, its entries, who wrote them and the newest entry as excerpt", () => {
    const dir = ensureKnowledge();
    const day = (n: number) => ["0" + n, "01", "2031"].join("."); // an invented date, built so the text holds none
    writeFileSync(join(dir, "channels.md"), `# Social channels\n\n- ${day(1)} · Jonas · Threads shows [Viewers](https://example.com/a) per post.\n`
      + `- ${day(2)} · Lena · Two replies came from cafés.\n${day(3)} · Sources: a list\n`);
    const k = (knowledgeView() as Record<string, unknown>[]).find((f) => f.name === "channels.md");
    expect(k).toMatchObject({ title: "Social channels", entries: 3, authors: ["Jonas", "Lena"], excerpt: "Two replies came from cafés." });
    expect(knowledgeEntries(`- ${day(1)} · Jonas · First.\n  more of the first\n- ${day(2)} · Nobody · Second.`)).toEqual([
      { date: day(1), who: "Jonas", text: "First.\n  more of the first" },
      { date: day(2), who: null, text: "Nobody · Second." }]);
    expect(knowledgeEntries(`${day(3)} · Milo, Research. Buyers pay · per order.`)[0]).toEqual({ date: day(3), who: "Milo", text: "Buyers pay · per order." });
  });

  it("the last blocks with trigger, length and how they ended", () => {
    const base = join(t.tmp, "runs", "sales");
    for (const [id, outcome] of [["20310101-100000", { reply: true }], ["20310101-120000", { reply: false }], ["20310101-140000", null]] as const) {
      mkdirSync(join(base, id), { recursive: true });
      writeFileSync(join(base, id, "prompt.md"), `# Block ${id}\n\nTrigger: New order from the CEO.\n`);
      if (outcome) writeFileSync(join(base, id, "outcome.json"), JSON.stringify(outcome));
    }
    const runs = runsView("sales") as { id: string; end: string; ok: boolean; trigger: string }[];
    expect(runs.map((r) => [r.id, r.end, r.ok])).toEqual([["20310101-140000", "running", true], ["20310101-120000", "no answer", false],
      ["20310101-100000", "done", true]]);
    expect(runs[0].trigger).toBe("New order from the CEO.");
    expect(runsView("nobody")).toBeNull();
    const old = join(base, "20301231-090000"); // a block from before the switch
    mkdirSync(old);
    writeFileSync(join(old, "prompt.md"), "# Block\n\nAuslöser: Neue Mail.\n");
    writeFileSync(join(old, "outcome.json"), JSON.stringify({ antwort: true, grund: null, gestoppt: null }));
    expect((runsView("sales") as { end: string; trigger: string }[]).at(-1)).toMatchObject({ end: "done", trigger: "Neue Mail." });
  });
});
