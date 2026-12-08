import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, isoLocal, paths, writeJson } from "@avs/core";
import { RUNTIMES } from "@avs/runtimes";
import type { CeoAnswer } from "@avs/shared";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { applyAnswer } from "../ceo/answer.js";
import { config, messenger, state } from "../ceo/settings.js";
import { runBlock, unitDue } from "../units/block.js";
import { readInbox } from "../units/messages.js";
import { assign, order } from "../units/orders.js";
import { settings, unitNow, unitState } from "../units/settings.js";
import { doneCheck } from "./done-check.js";
import { noteFallback, switchThread, usableRuntime } from "./fallback.js";
import { journalLimit, memoryHygiene } from "./memory-limits.js";
import { allRoutines, lastDue, parseWhen, setRoutine } from "./routines.js";
import { announceSkills, countSkillUse, curate, ensureSkillLibrary, provideSkillsTo, skillLibrary, skillUsage, skillsView } from "./skills.js";

// How the company learns and keeps going: learned skills, the fallback runtime, routines, the done-check, memory limits.

let t: TestCompany;
let told: string[];
const saved = { codex: RUNTIMES.codex.ready, claude: RUNTIMES.claude.ready, check: doneCheck.check };
beforeEach(() => {
  t = setUpCompany(true);
  told = [];
  messenger.notify = (text) => {
    told.push(text);
  };
});
afterEach(() => {
  Object.assign(RUNTIMES.codex, { ready: saved.codex });
  Object.assign(RUNTIMES.claude, { ready: saved.claude });
  t.restore();
});
const unit = (n: string) => settings()[1][n];
const skill = (name: string, description: string) => {
  const dir = join(ensureSkillLibrary(), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nSteps.\n`);
};

describe("learned skills", () => {
  it("every agent gets the given and the learned skills, outside its git", () => {
    skill("post-on-threads", "How we write a Threads post.");
    const work = join(t.tmp, "work");
    mkdirSync(work);
    spawnSync("git", ["-C", work, "init", "-q"]);
    const names = provideSkillsTo(work, "product");
    expect(names).toContain("post-on-threads");
    expect(existsSync(join(work, ".agents", "skills", "post-on-threads", "SKILL.md"))).toBe(true);
    expect(existsSync(join(work, ".claude", "skills", "post-on-threads", "SKILL.md"))).toBe(true);
    expect(readFileSync(join(work, ".git", "info", "exclude"), "utf8")).toContain(".agents/skills/");
    expect(skillsView().find((s) => s.name === "post-on-threads")).toMatchObject({ kind: "learned", description: "How we write a Threads post." });
  });

  it("use is counted from the block's events, and unused ones go to the archive after a month", () => {
    skill("post-on-threads", "x");
    skill("old-way", "y");
    const run = join(t.tmp, "run");
    mkdirSync(run);
    writeFileSync(join(run, "events.jsonl"), '{"cmd":"cat .agents/skills/post-on-threads/SKILL.md"}\n');
    expect(countSkillUse(run, "marketing")).toEqual(["post-on-threads"]);
    expect(skillUsage()["post-on-threads"].uses).toBe(1);
    const old = isoLocal(addDays(unitNow(), -40));
    writeJson(join(paths.state, "skills_usage.json"), { ...skillUsage(), "old-way": { created: old, uses: 2, last: old },
      "post-on-threads": { ...skillUsage()["post-on-threads"], created: old } });
    expect(curate()).toEqual(["old-way"]);
    expect(existsSync(join(skillLibrary.archive(), "old-way", "SKILL.md"))).toBe(true);
    expect(readInbox("ceo").at(-1)?.text).toContain("archived learned skills nobody used for 30 days: old-way");
    expect(curate(), "at most once a week").toEqual([]);
  });
});

describe("new skills", () => {
  it("the founder hears of a new or changed skill once, with who wrote it", () => {
    skill("post-on-threads", "How we write a Threads post.");
    expect(announceSkills("Jonas (Marketing)")).toEqual(["post-on-threads"]);
    expect(t.told()).toContain("New skill by Jonas (Marketing): post-on-threads. How we write a Threads post.\nChecked automatically: text only, nothing found; license: none found.");
    expect(told, "a skill is no Telegram message").toEqual([]);
    expect(announceSkills("Jonas (Marketing)")).toEqual([]);
    const file = join(skillLibrary.folder(), "post-on-threads", "SKILL.md");
    writeFileSync(file, "---\nname: post-on-threads\ndescription: Shorter posts.\n---\nSteps.\n");
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(announceSkills("Lena (Sales)")).toEqual(["post-on-threads"]);
    expect(t.told().at(-1)).toMatch(/^Skill changed by Lena \(Sales\): post-on-threads\. Shorter posts\.\nChecked automatically/);
  });
});

describe("the fallback runtime", () => {
  it("takes over when Codex cannot work, only if another runtime is signed in, and keeps a thread per runtime", () => {
    RUNTIMES.codex.ready = () => [true, "signed in"];
    RUNTIMES.claude.ready = () => [false, "no token"];
    const c = config();
    writeJson(join(paths.state, "quota.json"), { read: Date.now() / 1000, percent: 100, reset: null });
    expect(usableRuntime(c, "codex", 100)).toBeNull(); // nobody else signed in: the company waits as before
    RUNTIMES.claude.ready = () => [true, "token"];
    expect(usableRuntime(c, "codex", 100)?.name).toBe("claude");
    expect(usableRuntime({ ...c, runtime_fallback: false } as never, "codex", 100)).toBeNull();
    writeJson(join(paths.state, "quota.json"), { read: Date.now() / 1000, percent: 20, reset: null });
    expect(usableRuntime(c, "codex", 100)?.name).toBe("codex");
    expect(usableRuntime(c, "codex", 100, true)?.name, "blocks keep failing").toBe("claude");
    const st: { thread?: string | null; threads?: Record<string, string | null>; runtime_used?: string } = { thread: "codex-1" };
    switchThread(st, "codex", "claude");
    expect([st.thread, st.threads]).toEqual([null, { codex: "codex-1" }]);
    st.thread = "claude-1";
    switchThread(st, "codex", "codex");
    expect([st.thread, st.threads]).toEqual(["codex-1", { codex: "codex-1", claude: "claude-1" }]);
    noteFallback(true, "codex", "claude");
    noteFallback(true, "codex", "claude");
    noteFallback(false, "codex", "codex");
    expect(told).toEqual(["Problem: Codex cannot work right now (quota or sign-in); the company continues with Claude Code."]);
    expect(t.told().at(-1), "back to normal is only an update").toBe("Codex works again; the company is back on it.");
  });
});

describe("routines", () => {
  it("when is read and the last due time is found", () => {
    expect(parseWhen("weekly fri 16:00")?.[0]).toEqual({ kind: "weekly", day: 5 });
    expect(parseWhen("daily 25:00")).toBeNull();
    expect(parseWhen("monthly 31 08:00")).toBeNull();
    const now = new Date(2031, 0, 15, 12, 0); // a Wednesday
    expect(lastDue("daily 09:00", now)?.getDate()).toBe(15);
    expect(lastDue("daily 13:00", now)?.getDate()).toBe(14);
    expect(lastDue("weekly fri 16:00", now)?.getDate()).toBe(10);
    expect(lastDue("monthly 20 08:00", now)?.getMonth()).toBe(11);
  });

  it("the CEO sets one, the unit is woken with it once, and it can be stopped", async () => {
    const st = state();
    await applyAnswer(config(), st, answer({ routines: [{ to: "marketing", text: "Compare the reach of last week's posts.", when: "daily 00:00" }],
      stop_routines: ["t9"] }) as unknown as CeoAnswer, "b", null);
    expect(st.notes).toContain("There is no routine t9.");
    const [id, r] = Object.entries(allRoutines())[0];
    expect(r).toMatchObject({ unit: "marketing", when: "daily 00:00" });
    r.since = isoLocal(addDays(unitNow(), -2));
    writeJson(join(paths.state, "routines.json"), { [id]: r });
    expect(unitDue("marketing", unit("marketing"), unitState("marketing"))).toEqual(["routine",
      `Routine ${id} (daily 00:00): Compare the reach of last week's posts.`]);
    t.plan({ answer: unitAnswer() });
    await runBlock("marketing", "routine", `Routine ${id} (daily 00:00): x`);
    expect(unitDue("marketing", unit("marketing"), unitState("marketing"))?.[0]).not.toBe("routine");
    expect(setRoutine("marketing", "x", "sometimes")).toContain("is not");
  });
});

describe("the done-check", () => {
  it("a done claim without evidence stays open, with the reason", async () => {
    doneCheck.check = async () => ({ done: false, missing: "No link to the published post." });
    assign("marketing", "Publish the launch post.\n\nDone when: the post is online.");
    t.plan({ answer: unitAnswer({ goal: { state: "done", proof: "I wrote it." }, status: "waiting" }) });
    await runBlock("marketing", "order", "New order");
    const st = unitState("marketing");
    expect(st.order_open).toBe(true);
    expect(st.notes?.join(" ")).toContain("An independent check does not accept the order as done yet: No link to the published post.");
    expect(readInbox("ceo").some((m) => m.text.includes("finished the order"))).toBe(false);
    expect(order("marketing").text).toContain("Publish the launch post");
  });
});

describe("the done-check sees what was delivered", () => {
  it("messages of the order and of this answer count as arrived", async () => {
    let evidence = "";
    doneCheck.check = async (_c, _o, e) => {
      evidence = e;
      return { done: true, missing: "" };
    };
    assign("marketing", "Tell the CEO the price.\n\nDone when: the CEO has the price.");
    t.plan({ answer: unitAnswer({ goal: { state: "done", proof: "Sent." }, status: "waiting", messages: [{ to: "ceo", text: "The price is 9 euros.", wake: false }] }) });
    await runBlock("marketing", "order", "New order");
    expect(evidence).toContain("Delivered by the shell for this order (these messages have arrived):\n- to ceo: The price is 9 euros.");
    expect(evidence.match(/The price is 9 euros/g)).toHaveLength(1);
  });
});

describe("memory limits", () => {
  it("long files get a note, the journal moves to journal/ when it is too long", () => {
    const mem = join(t.tmp, "mem-test");
    mkdirSync(mem);
    writeFileSync(join(mem, "LESSONS.md"), "x".repeat(13_000));
    writeFileSync(join(mem, "JOURNAL.md"), "# Journal\n" + "y".repeat(journalLimit + 10));
    const notes = memoryHygiene(mem);
    expect(notes[0]).toContain("LESSONS.md is 13000 characters, over its limit of 12000");
    expect(notes[1]).toContain("Your journal moved to journal/JOURNAL-");
    expect(readFileSync(join(mem, "JOURNAL.md"), "utf8")).toContain("Earlier entries: journal/");
    expect(memoryHygiene(mem)).toHaveLength(1);
  });
});
