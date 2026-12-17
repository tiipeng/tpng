import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isoLocal, paths, sleep, writeJson } from "@avs/core";
import type { CeoAnswer } from "@avs/shared";
import { newProject } from "../../hq/edits.js";
import { intake } from "../../hq/intake.js";
import { tasks } from "../../hq/views.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { applyAnswer } from "../ceo/answer.js";
import { runCeoBlock } from "../ceo/block.js";
import { ceoFiles, config, founderMessages, state } from "../ceo/settings.js";
import { allIdeas } from "../ideas.js";
import { plans, projects, takeOver } from "../plans.js";
import { agentConfig } from "../units/prompts.js";
import { runBlock, unitRunner } from "../units/block.js";
import { deliver, readInbox } from "../units/messages.js";
import { assign, order, queue, runIdea, writeOrder } from "../units/orders.js";
import { statusLines } from "../units/overview.js";
import { recoverUnits, tick } from "../units/service.js";
import { saveUnit, settings, unitSettings, unitState } from "../units/settings.js";
import { projectsLines, setRank } from "./project-goals.js";
import { watchdogRound } from "./watchdog.js";

// The whole way of a piece of work in an invented company: the founder brings projects in, the CEO gives orders for one and
// then another, the people file what they make. No model, no account, no network.

/**
 * A colleague who knows only what its conversation told it. It files what ORDER.md asks for in the folder last named for the
 * order's project, or with its own notes when it knows none or may not write there. Who works in a project commits
 * everything there, as a builder does.
 */
const COLLEAGUE = (tmp: string) => `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const tmp = ${JSON.stringify(tmp)};
const args = process.argv.slice(2);
const threads = path.join(tmp, "threads");
fs.mkdirSync(threads, { recursive: true });
// Two units may start at once. Reserve the name before either writes its instructions.
let thread = args.includes("resume") ? args[args.indexOf("resume") + 1] : null;
for (let n = 1; !thread; n++) {
  const name = "thread-" + n;
  try {
    fs.writeFileSync(path.join(threads, name), "", { flag: "wx" });
    thread = name;
  } catch (e) { if (e.code !== "EEXIST") throw e; }
}
fs.appendFileSync(path.join(threads, thread), args[args.length - 1] + "\\n");
console.log(JSON.stringify({ type: "thread.started", thread_id: thread }));
const heard = fs.readFileSync(path.join(threads, thread), "utf8");
const rules = args.find((a) => a.startsWith("permissions.ceo.filesystem=")).slice("permissions.ceo.filesystem=".length);
const writable = Object.entries(JSON.parse(rules.replaceAll('"="', '":"'))).filter(([, v]) => v === "write").map(([p]) => p);
const own = process.cwd();
if (fs.existsSync(path.join(own, "ORDER.md"))) {
  const job = fs.readFileSync(path.join(own, "ORDER.md"), "utf8");
  const project = (/^Project: (.+)$/m.exec(job) || [])[1], what = (/Write (\\S+\\.md)/.exec(job) || [])[1];
  const told = heard.split(project + ": /").slice(1).map((x) => /^[^;\\n]*?\\/team\\/\\w+/.exec(x)).filter(Boolean).pop();
  const named = told && "/" + told[0];
  const there = named && fs.existsSync(named) && writable.some((w) => named === w || named.startsWith(w + "/"));
  if (what) fs.appendFileSync(path.join(there ? named : own, what), "for " + project + "\\n");
  fs.appendFileSync(path.join(own, "PRIVATE.md"), "my own note\\n");
} else {
  spawnSync("git", ["add", "-A"]);
  spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "work"]);
}
const plan = JSON.parse(fs.readFileSync(path.join(tmp, "plan.json"), "utf8"));
fs.writeFileSync(args[args.indexOf("-o") + 1], JSON.stringify(plan[0].answer));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 2 } }));
`;

const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const savedHome = intake.home;
const savedEnv = { ...process.env };
let t: TestCompany;
/** The founder's home folder, outside the installation. */
let home: string;

beforeEach(() => {
  t = setUpCompany(true);
  // as installed: everything of the company under one root, beside config/ and state/
  t.tmp = realpathSync(t.tmp);
  for (const d of ["config", "state", "projects", "units"]) mkdirSync(join(t.tmp, d), { recursive: true });
  Object.assign(paths, { root: t.tmp, config: join(t.tmp, "config"), state: join(t.tmp, "state") });
  const person = (name: string, title: string, fields = {}) => ({ active: true, person: name, title, memory: `units/${title.toLowerCase()}`, ...fields });
  const file = join(t.tmp, "config", "ceo.json");
  writeJson(file, { ...t.readConfig(), product: "Harbour prints", work_folder: "projects/harbour-prints", memory: "ceo",
    units: { marketing: person("Jonas", "Marketing"), sales: person("Lena", "Sales"), product: person("Ben", "Product") } });
  ceoFiles.config = file;
  ceoFiles.projects = join(t.tmp, "config", "projects.json");
  for (const d of ["ceo", "projects/harbour-prints"]) mkdirSync(join(t.tmp, d), { recursive: true });
  writeFileSync(join(t.tmp, "bin", "codex"), COLLEAGUE(t.tmp));
  chmodSync(join(t.tmp, "bin", "codex"), 0o755);
  home = realpathSync(mkdtempSync(join(tmpdir(), "avs-founder-home-")));
  intake.home = () => home;
  Object.assign(process.env, IDENT);
});
afterEach(() => {
  intake.home = savedHome;
  process.env = { ...savedEnv };
  t.restore();
  rmSync(home, { recursive: true, force: true });
});

function git(at: string, ...args: string[]): string {
  const p = spawnSync("git", ["-C", at, ...args], { encoding: "utf8" });
  if (p.status !== 0) throw new Error(p.stderr);
  return p.stdout;
}
/** A folder of the founder with one file in it. */
function existing(path: string): string {
  const f = join(home, path);
  mkdirSync(f, { recursive: true });
  writeFileSync(join(f, "index.html"), "<p>Hello</p>\n");
  return f;
}
async function bringIn(title: string, f: string): Promise<void> {
  expect(newProject({ title, text: "Goes on in the company.", folder: f })).toBe(true);
  await runIdea(Object.entries(allIdeas()).find(([, i]) => i.project === f && i.status === "new")![0]);
  expect(projects()[title]).toBe(f);
}
const planFor = (product: string, goal = "First sale") => takeOver({ product, goal, milestones: [
  { nr: 1, what: "Start", done_when: "online", who: "Ben", status: "open", evidence: "" }] });
/** The CEO's order for a project; returns what the shell answers it. */
async function ceoOrders(to: string, project: string, what: string): Promise<string> {
  const st = state();
  st.notes = [];
  await applyAnswer(config(), st, answer({ orders: [{ to, project, text: `Write ${what}.`, done_when: "it lies there" }] }) as unknown as CeoAnswer, "b", null);
  return st.notes.join(" ");
}
const done = { answer: unitAnswer({ results: [{ what: "Written", evidence: "the file" }] }) };
const goesOn = { answer: unitAnswer({ status: "continue" }) };
async function works(who: string, step: Record<string, unknown> = done, kind = "order"): Promise<void> {
  t.plan(step);
  await runBlock(who, kind, "Next");
}
/** Every file under a folder, without git's own and the shell's skills. */
function files(at: string): string[] {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    (e.name.startsWith(".") ? [] : e.isDirectory() ? walk(join(d, e.name)) : [relative(at, join(d, e.name))]));
  return existsSync(at) ? walk(at).sort() : [];
}
const made = (f: string) => files(f).filter((x) => x.startsWith("team/"));
const read = (...p: string[]) => readFileSync(join(...p), "utf8");
const own = (who: string) => join(t.tmp, "units", who);

describe("two orders for two projects", () => {
  it("each leave their file in their own project, also where the folders are called the same, and notes stay with the person", async () => {
    const [north, south] = [existing("north/shop"), existing("south/shop")];
    await bringIn("Shop North", north);
    await bringIn("Shop South", south);
    await planFor("Price list");
    expect(await ceoOrders("marketing", "Shop North", "flyer.md")).toContain("Your order is with Jonas");
    await works("marketing");
    expect(await ceoOrders("marketing", "Shop South", "poster.md")).toContain("Your order is with Jonas");
    await works("marketing");
    await ceoOrders("sales", "Price list", "prices.md");
    await works("sales");
    expect(made(north)).toEqual(["team/marketing/flyer.md"]);
    expect(made(south)).toEqual(["team/marketing/poster.md"]);
    expect(made(projects()["Price list"])).toEqual(["team/sales/prices.md"]);
    expect(made(join(t.tmp, "projects", "harbour-prints"))).toEqual([]);
    expect(files(own("marketing"))).toContain("PRIVATE.md");
    for (const f of [...files(own("marketing")), ...files(own("sales"))]) expect(f).not.toMatch(/flyer|poster|prices/);
  });

  it("the one pushed aside goes on in its own project afterwards", async () => {
    await bringIn("Shop North", existing("north/shop"));
    await planFor("Price list");
    for (const [i, p] of ["Shop North", "Price list", "Harbour prints"].entries()) setRank(p, i + 1);
    await ceoOrders("marketing", "Price list", "prices.md");
    await works("marketing", goesOn);
    expect(await ceoOrders("marketing", "Shop North", "flyer.md")).toContain("goes on afterwards");
    await works("marketing");
    expect([order("marketing").serves, queue("marketing").length]).toEqual(["Price list", 0]);
    await works("marketing");
    expect(read(projects()["Price list"], "team/marketing/prices.md")).toBe("for Price list\nfor Price list\n");
    expect(read(projects()["Shop North"], "team/marketing/flyer.md")).toBe("for Shop North\n");
  });
});

describe("which project is meant", () => {
  it("a folder name that two projects share names neither: nobody starts and no plan changes until the CEO names one", async () => {
    const [north, south] = [existing("north/shop"), existing("south/shop")];
    await bringIn("Shop North", north);
    await bringIn("Shop South", south);
    await planFor("Shop North", "Sell in the north");
    const before = projects();
    expect(await ceoOrders("marketing", "shop", "flyer.md")).toContain("was not handed over");
    expect(order("marketing")).toEqual({});
    const [notes] = await planFor("shop", "Sell in the south");
    expect(notes.join(" ")).toContain("Shop North, Shop South");
    expect(plans()["Shop North"].goal).toBe("Sell in the north");
    expect(projects()).toEqual(before);
    expect(await ceoOrders("marketing", "shop south", "flyer.md"), "its name is clear").toContain("Your order is with Jonas");
    await works("marketing");
    expect([made(north), made(south)]).toEqual([[], ["team/marketing/flyer.md"]]);
    await bringIn("Shop", existing("west/shop"));
    expect((await planFor("shop", "Sell in the west"))[0], "a project's own name goes before the others' folders").toEqual(["Plan for Shop saved."]);
    expect(await ceoOrders("sales", "shop", "list.md")).toContain("Your order is with Lena");
    expect(order("sales").serves).toBe("Shop");
  });

  it("a plan that writes a project's name in another case is for that project, not for a second one beside it", async () => {
    await planFor("Price list", "Ten prices");
    const before = projects();
    await planFor("price list", "Twenty prices");
    expect(projects()).toEqual(before);
    expect(plans()["Price list"].goal).toBe("Twenty prices");
  });

  it("a project registered by a path relative to the installation gets its files as well", async () => {
    mkdirSync(join(t.tmp, "projects", "book"));
    writeJson(join(paths.state, "projects.json"), { Book: "projects/book" });
    await ceoOrders("marketing", "Book", "blurb.md");
    await works("marketing");
    expect(made(join(t.tmp, "projects", "book"))).toEqual(["team/marketing/blurb.md"]);
  });

  it("a project that moves while an order for it goes on gets the rest of the work at its new place", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    await ceoOrders("marketing", "Shop North", "flyer.md");
    await works("marketing", goesOn);
    const after = join(home, "moved", "shop-north");
    mkdirSync(join(home, "moved"));
    renameSync(before, after);
    await bringIn("Shop North", after);
    expect(unitState("marketing").thread, "the same conversation goes on").toBe("thread-1");
    await works("marketing", done, "continue");
    expect(read(after, "team/marketing/flyer.md")).toBe("for Shop North\nfor Shop North\n");
    expect(files(own("marketing"))).not.toContain("flyer.md");
    expect(existsSync(before)).toBe(false);
  });

  it("a project that moves while it is being built is built on at its new place", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    await works("product", goesOn);
    const after = join(home, "shop-north");
    renameSync(before, after);
    await bringIn("Shop North", after);
    writeFileSync(join(after, "prices.html"), "<p>New</p>\n");
    await works("product", goesOn, "continue");
    expect(existsSync(before), "the old folder does not come back empty").toBe(false);
    expect(git(after, "ls-files")).toContain("prices.html");
    expect(order("product")).toMatchObject({ project: after, buildplan: true });
    expect(order("product").text).toContain(after);
    expect(order("product").text).not.toContain(before);
  });

  it("a project that starts while a conversation goes on is known in its next block", async () => {
    await ceoOrders("marketing", "Harbour prints", "flyer.md");
    await works("marketing", goesOn);
    await planFor("Price list");
    await works("marketing", goesOn, "continue");
    expect(read(t.tmp, "threads", "thread-1")).toContain(`Price list: ${join(projects()["Price list"], "team", "marketing")}`);
  });
});

/** One round of the service: whoever has a reason to work does a block. Returns who worked. */
async function round(step: Record<string, unknown> = goesOn): Promise<string[]> {
  const running = new Map<string, Promise<void>>();
  t.plan(step); // all units in this round read the same answer
  tick(running);
  const who = [...running.keys()];
  await Promise.all(running.values());
  return who;
}
/** The founder moves a folder on the computer; HQ knows nothing of it yet. */
function move(from: string, to: string): string {
  const after = join(home, to);
  mkdirSync(dirname(after), { recursive: true });
  renameSync(from, after);
  return after;
}
const ideaOf = (f: string) => Object.entries(allIdeas()).find(([, i]) => i.project === f)!;
/** What the shell told the CEO about work that cannot go on. */
const outages = () => readInbox("ceo").filter((m) => m.source === "shell" && m.wake && m.text.includes("cannot go on")).map((m) => m.text);

describe("a project that moves before HQ knows", () => {
  it.each([["north/shop", "moved/shop"], ["north $& east/my $1 shop", "moved $& there/my $$ new $` shop"]])(
    "is not built on at the old place, the CEO hears why, and work goes on at the new one: %s to %s", async (from, to) => {
      const before = existing(from);
      await bringIn("Shop North", before);
      expect(await round()).toEqual(["product"]);
      saveUnit("product", { ...unitState("product"), block: { id: "x-block", pid: 0, start: isoLocal(new Date()) } });
      recoverUnits(); // the shell restarted in the middle of a block
      const after = move(before, to);
      rmSync(dirname(before), { recursive: true });
      const job = order("product");

      expect(await round(), "nobody works where the project was").toEqual([]);
      expect(await round()).toEqual([]);
      expect(readdirSync(home), "and no folder comes back there").toEqual([to.split("/")[0]]);
      expect(order("product"), "the order waits as it is").toEqual(job);
      expect(outages(), "the CEO hears it once").toHaveLength(1);
      for (const part of ["Ben (Product)", "Shop North", before, "moved", "Robin", "Existing project", "the same name"]) expect(outages()[0]).toContain(part);

      expect(newProject({ title: "Shop North", text: "It moved.", folder: after }), "HQ takes the new place").toBe(true);
      expect(await runIdea(ideaOf(after)[0])).toContain("goes on at its new place");
      expect(ideaOf(after)[1].status, "it is not started a second time later").toBe("started");
      expect(order("product")).toEqual({ ...job, project: after, text: job.text!.split(before).join(after) });
      writeFileSync(join(after, "prices.html"), "<p>New</p>\n");
      expect(await round()).toEqual(["product"]);
      expect(git(after, "ls-files")).toContain("prices.html");
      expect(unitState("product").thread, "the same conversation").toBe("thread-1");
      expect(existsSync(dirname(before))).toBe(false);
    });

  it("everybody sees why it waits: the CEO in its overviews and after a day from the watchdog, the founder in HQ", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    await round();
    const away = move(before, "away");
    await round();
    expect(projectsLines().join("\n")).toContain(`${before} is not there now`);
    expect(statusLines().join("\n")).toContain("waiting until the folder of its project");
    expect(tasks().find((p) => p.id === "product")).toMatchObject({ now: { kind: "wait", text: "waiting: the folder of its project is gone" } });
    saveUnit("product", { ...unitState("product"), last_end: isoLocal(new Date(Date.now() - 25 * 3_600_000)) });
    watchdogRound();
    expect(readInbox("ceo").at(-1)!.text).toContain(`the folder of its project, ${before}, is gone`);
    renameSync(away, before);
    await round();
    expect([...projectsLines(), ...statusLines()].join("\n")).not.toMatch(/is not there now|waiting until the folder/);
  });

  it("goes on by itself when the folder is put back, also with a message that came meanwhile", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    await round();
    const away = move(before, "away");
    expect(await round()).toEqual([]);
    deliver("ceo", "product", "Round corners, please.", true);
    expect(await round()).toEqual([]);
    expect(readInbox("product").map((m) => m.text), "unread, not lost").toEqual(["Round corners, please."]);
    renameSync(away, before);
    expect(await round()).toEqual(["product"]);
    expect([readInbox("product"), order("product").project, unitState("product").folder_gone]).toEqual([[], before, undefined]);
    move(before, "away");
    await round();
    expect(outages(), "gone a second time, it is told again").toHaveLength(2);
  });

  it("may move back to where it was", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    await round();
    const after = move(before, "moved/shop");
    await bringIn("Shop North", after);
    renameSync(after, before);
    await round();
    await bringIn("Shop North", before);
    expect(await round()).toEqual(["product"]);
    expect([order("product").project, existsSync(after)]).toEqual([before, false]);
  });

  it("an order not begun yet is neither lost nor pushed aside, also where the old place cannot be made again", async () => {
    const north = existing("north/shop");
    await bringIn("Shop North", north);
    const job = order("product");
    const away = move(north, "away");
    rmSync(join(home, "north"), { recursive: true });
    writeFileSync(join(home, "north"), "a file now");
    expect(await round()).toEqual([]);
    const south = existing("south/shop");
    expect(newProject({ title: "Shop South", text: "Goes on.", folder: south })).toBe(true);
    expect(await runIdea(ideaOf(south)[0])).toContain("starts as soon as");
    expect(await ceoOrders("product", "Harbour prints", "flyer.md")).toContain("as a message");
    expect(order("product")).toEqual(job);
    expect([outages().length, ideaOf(south)[1].status]).toEqual([1, "waiting"]);
    rmSync(join(home, "north"));
    move(away, "north/shop");
    expect(await round()).toEqual(["product"]);
    expect(unitState("product").order_open).toBe(true);
  });

  it("while a block for it runs, that block is the last one at the old place", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    const working = round();
    for (let i = 0; i < 500 && !unitState("product").block; i++) await sleep(0.01);
    move(before, "moved/shop");
    expect(await working).toEqual(["product"]);
    expect(await round()).toEqual([]);
    expect([existsSync(before), order("product").project, unitState("product").order_open, outages().length]).toEqual([false, before, true, 1]);
  });

  it("an order that is over does not hold anyone to the old place", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    await round();
    const st = unitState("product");
    delete st.order_open;
    saveUnit("product", { ...st, continue: false });
    move(before, "moved/shop");
    deliver("ceo", "product", "How long did it take?", true);
    expect(await round(done)).toEqual(["product"]);
    expect([existsSync(before), readInbox("product"), outages()]).toEqual([false, [], []]);
  });

  it("who may write in the company's projects may not write where one was", async () => {
    const before = existing("north/shop");
    await bringIn("Shop North", before);
    const mayWrite = () => {
      const [c, bs] = settings();
      return agentConfig(c, { ...bs.product, projects: true }).write_dirs;
    };
    expect(mayWrite()).toContain(before);
    move(before, "moved/shop");
    expect(mayWrite()!.filter((f) => f.startsWith(before))).toEqual([]);
  });

  it("the company's first product does not come back empty either, through its CEO or whoever works in its folder", async () => {
    const cfg = t.readConfig() as { units: Record<string, Record<string, unknown>> };
    cfg.units.marketing.work_folder = "projects/harbour-prints";
    t.config({ units: cfg.units });
    const before = join(t.tmp, "projects", "harbour-prints");
    const ceoWorks = async () => {
      t.plan({ answer: answer() });
      await runCeoBlock("wake_up", "Wake-up call.");
    };
    await ceoWorks();
    await ceoOrders("marketing", "company", "flyer.md");
    expect(await round()).toEqual(["marketing"]);
    const after = move(before, "harbour");
    await ceoWorks();
    expect(await round()).toEqual(["marketing"]);
    expect(existsSync(before)).toBe(false);
    await bringIn("Harbour prints", after);
    const [c, bs] = settings();
    expect([c.work_folder, bs.marketing.work_folder, bs.product.work_folder]).toEqual([after, after, after]);
    await ceoWorks();
    expect([existsSync(before), existsSync(join(after, ".agents"))]).toEqual([false, true]);
  });
});

describe("what the team made stays out of the project's git", () => {
  it("in a folder that becomes a repository only when the builder starts", async () => {
    const shop = existing("north/shop");
    await bringIn("Shop North", shop);
    await ceoOrders("marketing", "Shop North", "buyers.md");
    await works("marketing");
    await works("product", goesOn);
    const committed = git(shop, "ls-files").split("\n");
    expect(committed, "the builder committed everything git showed it").toContain("index.html");
    expect(committed.filter((f) => f.startsWith("team/"))).toEqual([]);
  });

  it("in a worktree and in a part of a larger repository", async () => {
    const all = existing("all");
    git(all, "init", "-q");
    git(all, "add", "-A");
    git(all, "commit", "-qm", "start");
    const tree = join(home, "tree");
    git(all, "worktree", "add", "-q", tree);
    const part = existing("all/part");
    await bringIn("Tree", tree);
    await bringIn("Part", part);
    for (const p of ["Tree", "Part"]) {
      await ceoOrders("marketing", p, "buyers.md");
      await works("marketing");
      expect(made(projects()[p])).toEqual(["team/marketing/buyers.md"]);
      expect(git(projects()[p], "status", "--porcelain", "-uall"), p).not.toContain("buyers.md");
    }
  });
});

describe("handover review", () => {
  const newRole = (name: string, fields: object = {}) => {
    const cfg = t.readConfig() as { units: Record<string, Record<string, unknown>> };
    cfg.units[name] = { active: true, person: name, title: name, memory: `units/${name}`, ...fields };
    t.config({ units: cfg.units });
  };

  it("a CEO order for a named project waits without a replacement file in memory", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    await ceoOrders("marketing", "Site", "announcement.md");
    const job = order("marketing");
    const after = move(before, "new/site");
    expect(await round(done)).not.toContain("marketing");
    expect(order("marketing")).toEqual(job);
    expect(existsSync(join(own("marketing"), "announcement.md"))).toBe(false);
    expect(tasks().find((p) => p.id === "marketing")).toMatchObject({ now: { kind: "wait" } });
    await bringIn("Site", after);
    expect(await round(done)).toContain("marketing");
    expect(readdirSync(join(t.tmp, "threads"))).toHaveLength(2);
    expect(existsSync(join(after, "team", "marketing", "announcement.md"))).toBe(true);
  });

  it("the first CEO block does not restore a moved work folder", async () => {
    const before = join(t.tmp, "projects", "harbour-prints");
    move(before, "first");
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call.");
    expect(existsSync(before)).toBe(false);
  });

  it("a unit's very first company order does not recreate the configured product", async () => {
    newRole("marketing", { work_folder: "projects/harbour-prints" });
    const before = join(t.tmp, "projects", "harbour-prints");
    move(before, "first");
    await ceoOrders("marketing", "company", "general.md");
    expect(await round(done)).toContain("marketing");
    expect(existsSync(before)).toBe(false);
  });

  it("an equivalent configured path follows the primary project", async () => {
    newRole("marketing", { work_folder: "./projects/harbour-prints" });
    const before = join(t.tmp, "projects", "harbour-prints");
    const after = move(before, "first");
    await bringIn("Harbour prints", after);
    expect(settings()[1].marketing.work_folder).toBe(after);
  });

  it("a reviewer cannot lose the order while the folder is missing", async () => {
    newRole("review");
    const before = existing("site");
    await bringIn("Site", before);
    assign("review", "Review milestone A", { source: "shell", project: before, report_to: "product" });
    const job = order("review");
    move(before, "moved/site");
    await round(done);
    await ceoOrders("review", "company", "other.md");
    expect(order("review")).toEqual(job);
    expect(readInbox("review").some((m) => m.text.includes("other.md"))).toBe(true);
  });

  it("a pending acceptance survives another intake", async () => {
    newRole("requirements");
    const first = join(t.tmp, "projects", "harbour-prints");
    assign("requirements", "Check for acceptance", { source: "shell", project: first, acceptance: true, report_to: "product" });
    const job = order("requirements");
    move(first, "first");
    const next = existing("second");
    await bringIn("Second", next);
    expect(order("requirements")).toEqual(job);
    expect(ideaOf(next)[1].status).toBe("waiting");
  });

  it("a missing folder replaced by a regular file does not become writable", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    move(before, "somewhere");
    writeFileSync(before, "unrelated file");
    const [c, bs] = settings();
    const a = agentConfig(c, { ...bs.marketing, projects: true });
    expect(a.write_dirs).not.toContain(before);
  });

  it("an unrelated active unit remains on its own folder after a primary move", async () => {
    const own = existing("brand");
    newRole("marketing", { work_folder: own });
    const before = join(t.tmp, "projects", "harbour-prints");
    const after = move(before, "first");
    await bringIn("Harbour prints", after);
    const [c, bs] = settings();
    expect(bs.marketing.work_folder).toBe(own);
    expect(agentConfig(c, bs.marketing).write_dirs).not.toContain(after);
  });

  it("consecutive moves keep the unstarted order and show no extra work", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    const original = order("product");
    const mid = move(before, "mid");
    await bringIn("Site", mid);
    const after = move(mid, "final");
    await bringIn("Site", after);
    expect(order("product")).toEqual({ ...original, project: after, text: original.text!.split(before).join(after) });
    expect([existsSync(mid), existsSync(before), queue("product")]).toEqual([false, false, []]);
  });
  it("an order accepted by the scheduler still waits if the folder vanishes before the block starts", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    const job = order("product");
    const run = unitRunner.runBlock;
    unitRunner.runBlock = async (...args) => {
      move(before, "after");
      return run(...args);
    };
    try { await round(); } finally { unitRunner.runBlock = run; }
    expect(existsSync(before)).toBe(false);
    expect(order("product")).toEqual(job);
    await round();
    expect(outages()).toHaveLength(1);
  });

  it("reminds the CEO about an unstarted order that waited a full day for its folder", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    move(before, "after");
    writeOrder("product", { ...order("product"), since: isoLocal(new Date(Date.now() - 25 * 3_600_000)) });
    await round();
    expect(watchdogRound()).toContain("product");
    expect(readInbox("ceo").at(-1)?.text).toContain("the folder of its project");
    expect(watchdogRound()).not.toContain("product");
  });

  it("a folder replaced by a regular file can be brought back from its new location", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    const after = move(before, "after");
    writeFileSync(before, "unrelated file");
    await bringIn("Site", after);
    expect(order("product").project).toBe(after);
    expect(readFileSync(before, "utf8")).toBe("unrelated file");
  });

  it("a project selected in HQ must still be a directory at intake", async () => {
    const before = existing("site");
    expect(newProject({ title: "Site", text: "Goes on.", folder: before })).toBe(true);
    move(before, "after");
    writeFileSync(before, "unrelated file");
    expect(await runIdea(ideaOf(before)[0])).toBeNull();
    expect(projects().Site).toBeUndefined();
    expect(order("product")).toEqual({});
  });

  it("a named order for the builder survives intake of its moved project", async () => {
    const before = join(t.tmp, "projects", "harbour-prints");
    await ceoOrders("product", "Harbour prints", "release.md");
    const job = order("product");
    const after = move(before, "first");
    await bringIn("Harbour prints", after);
    expect(order("product")).toEqual(job);
  });

  it("relative registry entries are resolved to the same location before granting write access", () => {
    const before = join(t.tmp, "projects", "existing");
    mkdirSync(before);
    writeJson(join(paths.state, "projects.json"), { Existing: "projects/existing" });
    const [c, bs] = settings();
    const a = agentConfig(c, { ...bs.marketing, projects: true });
    expect(a.write_dirs).toContain(before);
    expect(a.write_dirs).not.toContain("projects/existing");
  });
  it("the CEO does not start again in the old folder if a move happens during startup", async () => {
    const before = join(t.tmp, "projects", "harbour-prints");
    t.plan({ answer: answer() });
    t.writeFounder("Work on the new brief");
    const pending = founderMessages();
    const work = runCeoBlock("wake_up", "Wake-up call.");
    move(before, "after");
    await work;
    expect(founderMessages()).toEqual(pending);
    expect(existsSync(before)).toBe(false);
  });

  it("a move after gathering the unit input does not silently close the first order", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    const work = round();
    move(before, "after");
    await work;
    expect(existsSync(before)).toBe(false);
    expect(order("product").new || unitState("product").order_open).toBe(true);
  });

  it("the CEO sees a refused message while the original order is waiting", async () => {
    const before = existing("site");
    await bringIn("Site", before);
    const job = order("product");
    move(before, "after");
    await round();
    for (let i = 0; i < unitSettings.pairLimit; i++) deliver("ceo", "product", "Update", false);
    const result = await ceoOrders("product", "company", "other.md");
    expect(result).toContain("not delivered");
    expect(result).not.toContain("as a message");
    expect(order("product")).toEqual(job);
  });
  it("moving a project does not give a past reviewer its new working directory", async () => {
    newRole("review");
    const before = existing("site");
    await bringIn("Site", before);
    writeOrder("review", { text: "A completed review", new: false, project: before, source: "shell" });
    saveUnit("review", { last_end: isoLocal(new Date()) });
    const after = move(before, "after");
    await bringIn("Site", after);
    const [c, bs] = settings();
    expect(agentConfig(c, bs.review).work_folder).toBe(bs.review.memory);
    expect(agentConfig(c, bs.review).write_dirs).not.toContain(after);
  });
  it.each([true, false])("the founder can re-register a waiting intake after a move, also after a retry: %s", async (retry) => {
    const first = existing("first");
    await bringIn("First", first);
    const second = existing("second");
    await bringIn("Second", second);
    const [id, pending] = ideaOf(second);
    expect(pending.status).toBe("waiting");
    const after = move(second, "after");
    if (retry) expect(await runIdea(id)).toBeNull();
    expect(newProject({ title: "Second", text: "It moved.", folder: after })).toBe(true);
    expect(ideaOf(after)[0]).toBe(id);
    expect(allIdeas()[id]).toMatchObject({ status: "new", time: pending.time });
    expect(allIdeas()[id].idea).toContain(pending.idea);
    expect(projects().Second).toBe(second);
    expect(await runIdea(id)).toContain("starts as soon as");
    expect([projects().Second, allIdeas()[id].status]).toEqual([after, "waiting"]);
    expect(order("product").project).toBe(first);
  });
});
