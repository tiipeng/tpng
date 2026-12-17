import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isoLocal, paths, today } from "@avs/core";
import { buildplanFiles } from "../agents/buildplan.js";
import { messenger, updatesFile } from "../agents/ceo/settings.js";
import { addIdea, allIdeas } from "../agents/ideas.js";
import { runBlock } from "../agents/units/block.js";
import { deliver, readInbox, takeInbox } from "../agents/units/messages.js";
import { openRequest } from "../agents/company/requests.js";
import { buildProduct } from "../agents/units/orders.js";
import { saveUnit, unitSettings, unitState } from "../agents/units/settings.js";
import { setUpCompany, unitAnswer, type TestCompany } from "../testing/company.js";
import { setSwitch } from "./edits.js";
import { ideasView, monthTurnover, projectsView, salesView, roleFile, tasks, team } from "./views.js";
import { markForSale } from "../agents/company/products.js";

// What HQ shows of the company's work.

let t: TestCompany;
const savedSkills = { ...buildplanFiles };
beforeEach(() => {
  t = setUpCompany(true);
  t.initRepo();
  Object.assign(t.units.product, { title: "Engineering", projects: true, strand: "engineering" });
  Object.assign(t.units.review, { work_folder: join(t.tmp, "repo"), projects: true, wake: "on_call", strand: "engineering" });
  t.config({ units: t.units });
  buildplanFiles.skills = join(t.tmp, "skills");
  messenger.notify = () => undefined;
});
afterEach(() => {
  Object.assign(buildplanFiles, savedSkills);
  t.restore();
});

const plan = (m1: string[]) => "# Build plan: Club\n\n## M1 Core flow\nReviewed: no\n\n"
  + m1.map((s, i) => `### S-00${i + 1} Something\nAcceptance:\n- [browser] works.\nStatus: ${s}\n\n`).join("");

describe("HQ and the build plan", () => {
  beforeEach(() => {
    expect(buildProduct("product")).toContain("Your order is with");
  });

  it("shows progress and opens the plan", async () => {
    t.plan({ write: { "repo/docs/STORIES.md": plan(["done", "todo"]) }, answer: unitAnswer() });
    await runBlock("product", "order", "New order");
    const ben = team().find((p) => p.id === "product") as { build: Record<string, unknown> };
    expect([ben.build.done, ben.build.stories, ben.build.reviewed]).toEqual([1, 2, 0]);
    expect(String(ben.build.file).endsWith("docs/STORIES.md")).toBe(true);
    expect((team().find((p) => p.id === "sales") as { build: unknown }).build).toBeNull();
  });

  it("lists order, current work and what is next for everyone", async () => {
    t.plan({ write: { "repo/docs/STORIES.md": plan(["done", "doing", "todo"]) }, answer: unitAnswer({ status: "continue",
      results: [{ what: "S-001", evidence: "green" }], goal: { state: "open", proof: "" } }) });
    await runBlock("product", "order", "New order");
    deliver("ceo", "product", "Take the domain demo.studio.example.");
    const opened = Object.fromEntries(tasks().map((a) => [a.id, a])) as Record<string, Record<string, Record<string, unknown>>>;
    const ben = opened.product;
    expect(ben.order.open).toBe(true);
    expect(ben.order.text).toContain("Build the product");
    expect(ben.order.done_when).toContain("Reviewed: yes");
    expect(ben.now).toEqual({ kind: "go", text: "continues shortly" });
    expect((ben.next.points as string[]).slice(0, 2)).toEqual(["In progress: S-002 Something", "S-003 Something"]);
    expect((ben.next.points as string[])[2]).toContain("Message from CEO: Take the domain");
    const items = ben.next.items as unknown as { kind: string; label: string; text: string }[];
    expect(items.map((i) => [i.kind, i.label])).toEqual([["story", "Story in progress"], ["story", "Story"], ["message", "From CEO"]]);
    expect(items[2].text).toBe("Take the domain demo.studio.example.");
    expect((ben.delivered as unknown as { what: string; evidence: string }[])[0]).toMatchObject({ what: "S-001", evidence: "green" });
    expect(opened.ceo.now.kind).toBe("wait");
    expect(opened.ceo.delivered).toEqual([]);
    // a CEO that works alone delivers too: its reports of the day, without the greeting
    for (const text of ["CEO: Hi Sam! The shop is built. Orders pass.", "Approval needed", "CEO: Tested at three widths."]) {
      appendFileSync(updatesFile(), JSON.stringify({ time: isoLocal(new Date()), kind: "info", text }) + "\n");
    }
    expect((tasks()[0].delivered as unknown as { what: string }[]).map((d) => d.what)).toEqual(["Tested at three widths.", "The shop is built."]);
    t.config({ ceo_on_call: true });
    expect((Object.fromEntries(tasks().map((a) => [a.id, a])) as Record<string, Record<string, Record<string, string>>>).ceo.now.text)
      .toContain("on call only");
  });

  it("shows the running block in the agent's words", () => {
    const run = join(t.tmp, "runs", "product", "x-100000");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "events.jsonl"), '{"type": "item.completed", "item": {"type": "agent_message", "text": "I am building the sign-in by phone number."}}\n'
      + '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"status\\": \\"continue\\"}"}}\n');
    const st = unitState("product");
    const start = new Date();
    start.setHours(10, 0, 0, 0);
    st.block = { id: "x-100000", pid: 1, start: isoLocal(start) };
    saveUnit("product", st);
    t.config({ night_rest: false });
    const ben = Object.fromEntries(tasks().map((a) => [a.id, a])).product as { now: { text: string } };
    expect(ben.now.text).toBe("working since 10:00: I am building the sign-in by phone number.");
    // the team says since when, for HQ's line at the top; whoever rests has no time
    expect(team().find((p) => p.id === "product")).toMatchObject({ working: true, since: isoLocal(start) });
    expect(team().find((p) => p.id === "sales")).toMatchObject({ working: false, since: null });
  });

  it("a unit with an open order waits for the colleague it asked, otherwise for the CEO", () => {
    t.config({ night_rest: false });
    const st = unitState("sales");
    Object.assign(st, { order_open: true, order_since: "2000-01-01T10:00:00+07:00", continue: false });
    saveUnit("sales", st);
    const lena = () => (Object.fromEntries(tasks().map((a) => [a.id, a])).sales as { now: { text: string } }).now.text;
    expect(lena()).toBe("waiting for an answer from the CEO");
    openRequest("sales", "marketing", "Please publish the page.");
    takeInbox("marketing");
    expect(lena()).toBe("waiting for an answer from Jonas");
  });

  it("says when a quiet message will be read, and shortly once it wakes", () => {
    t.config({ night_rest: false });
    deliver("sales", "marketing", "The page has no buy button yet.");
    const sent = readInbox("marketing")[0].time;
    const at = isoLocal(new Date(new Date(sent).getTime() + unitSettings.quietMinutes * 60_000)).slice(11, 16);
    const jonas = () => (Object.fromEntries(tasks().map((a) => [a.id, a])).marketing as { now: { kind: string; text: string } }).now;
    expect(jonas()).toEqual({ kind: "wait", text: `reads a message from Lena at ${at}` });
    deliver("ceo", "marketing", "Answer this one now.", true);
    expect(jonas()).toEqual({ kind: "go", text: "reads a message from CEO shortly" });
  });
});

describe("ideas and roles in HQ", () => {
  it("HQ runs or drops an idea", async () => {
    t.units.requirements = { active: true, person: "Ida", title: "Requirements", memory: join(t.tmp, "b_requirements"), projects: true, priority: 3 };
    t.config({ units: t.units });
    const k = addIdea("ventures", { title: "Menu translator", idea: "Translate menus." }, new Date().toISOString())!;
    expect(ideasView()[0].status).toBe("new");
    await setSwitch({ what: "idea", id: k, value: "drop" });
    expect(allIdeas()[k].status).toBe("dropped");
    expect(await setSwitch({ what: "idea", id: k, value: "run" })).toBeNull();
    expect(ideasView()).toEqual([]);
  });

  it("a role file names every runtime", () => {
    const file = roleFile("review") as { settings: { runtimes: { id: string }[] } };
    expect(new Set(file.settings.runtimes.map((r) => r.id))).toEqual(new Set(["codex", "claude", "gemini"]));
  });
});

describe("money and projects on Today", () => {
  it("shows this month's paid turnover and the CEO's next step on the project card", () => {
    expect(monthTurnover()).toBe("0 €");
    const month = today().slice(0, 7);
    writeFileSync(join(paths.state, "stripe_sales.json"), JSON.stringify({ last: 0, sales: {
      a: { time: `${month}-01T10:00`, amount: 1900, currency: "eur" },
      b: { time: `${month}-02T10:00`, amount: 950, currency: "eur" },
      c: { time: `${month}-03T10:00`, amount: 3500, currency: "usd", product: "Guide", delivered: "x" },
      d: { time: "2000-01-01T10:00", amount: 9900, currency: "eur" },
    } }));
    expect(monthTurnover()).toBe("28.50 € + 35 USD");
    expect(salesView()).toMatchObject({ turnover: "28.50 € + 35 USD", count: 3 });
    expect((salesView().items as { amount: string }[]).map((x) => x.amount)).toEqual(["35 USD", "9.50 €", "19 €"]);
    const repo = join(t.tmp, "repo");
    markForSale(repo); // for sale already or from now on
    const name = String(projectsView().find((p) => p.folder === repo)?.name);
    writeFileSync(join(paths.state, "ceo_plan.json"), JSON.stringify({ [name]: { goal: "First sale", milestones: [
      { what: "Build it", status: "done" }, { what: "Sell it directly", status: "running" }, { what: "Decide", status: "open" }] } }));
    expect(projectsView().find((p) => p.folder === repo)?.ceo_plan).toEqual({ done: 1, total: 3, up_now: "Sell it directly" });
  });
});
