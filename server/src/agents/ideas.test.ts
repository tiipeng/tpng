import { readdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CeoAnswer } from "@avs/shared";
import { applyAnswer } from "./ceo/answer.js";
import { config, messenger, state } from "./ceo/settings.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../testing/company.js";
import { addIdea, allIdeas, bookings, months } from "./ideas.js";
import { runBlock } from "./units/block.js";
import { readInbox } from "./units/messages.js";
import { assign, buildProduct, nextIdea, order, runIdea } from "./units/orders.js";
import { saveUnit, unitState } from "./units/settings.js";

// Ideas from research and finance entries.

const IDEA = { title: "Menu translator", idea: "Restaurants translate their menu for tourists.", who_pays: "Restaurants in tourist towns, 19 € a month",
  why_now: "travel boom", smallest_test: "landing page with pre-order", risks: "Google Lens is free", evidence_links: "https://example.org" };

let t: TestCompany;
let told: string[];
beforeEach(() => {
  t = setUpCompany(true);
  Object.assign(t.units.ventures, { fields: ["ideas"], strand: "research" });
  t.units.finance = { active: true, person: "Clara", title: "Finance", fields: ["bookings"], memory: join(t.tmp, "b_finance"), priority: 5 };
  t.units.requirements = { active: true, person: "Ida", title: "Requirements", memory: join(t.tmp, "b_requirements"), projects: true, priority: 3 };
  t.config({ units: t.units });
  told = [];
  messenger.notify = (text) => {
    told.push(text);
  };
});
afterEach(() => t.restore());

async function block(name: string, step: Record<string, unknown>, kind = "order", trigger = "New order"): Promise<void> {
  t.plan(step);
  await runBlock(name, kind, trigger);
}

describe("ideas", () => {
  it("research hands in an idea and the founder hears of it", async () => {
    assign("ventures", "Find ideas.\n\nDone when: one idea.");
    await block("ventures", { answer: unitAnswer({ ideas: [IDEA], bookings: [] }) });
    expect(Object.values(allIdeas()).map((i) => i.status)).toEqual(["new"]);
    expect(t.told().at(-1)).toContain("Menu translator");
    const asked = readInbox("ceo").find((m) => m.text.includes("New idea"));
    expect(asked?.wake, "the CEO is woken to assess the idea").toBe(true);
    expect(asked?.text).toContain("id menu-translator");
    await block("ventures", { answer: unitAnswer({ ideas: [IDEA], bookings: [] }) }, "continue", "continue");
    expect(Object.keys(allIdeas()).length, "the same open idea only once").toBe(1);
  });

  it("the CEO's assessment is kept next to the idea and the founder hears it", async () => {
    addIdea("ventures", IDEA, "2031-01-01T10:00:00+07:00");
    const st = state();
    await applyAnswer(config(), st, answer({ idea_assessments: [{ id: "menu-translator", assessment: "Fits our means; test it first." },
      { id: "gone", assessment: "x" }] }) as unknown as CeoAnswer, "b", null);
    expect(allIdeas()["menu-translator"].ceo_note).toBe("Fits our means; test it first.");
    expect(told.at(-1)).toContain('Decision: New idea "Menu translator". CEO: Fits our means');
    expect((st.notes ?? []).join(" ")).toContain("Assessment for idea gone not taken");
  });

  it("only research may hand in ideas", async () => {
    assign("sales", "x\n\nDone when: y.");
    await block("sales", { answer: unitAnswer({ ideas: [IDEA], bookings: [] }) });
    expect(allIdeas()).toEqual({});
    expect((unitState("sales").notes ?? []).join(" ")).toContain("belongs to research");
  });

  it("running an idea creates a project with the idea and starts requirements", async () => {
    const k = addIdea("ventures", IDEA, new Date().toISOString())!;
    const sentence = await runIdea(k);
    const i = allIdeas()[k];
    expect(i.status).toBe("started");
    expect(dirname(i.project!)).toBe(join(t.tmp, "projects"));
    expect(readFileSync(join(i.project!, "docs", "IDEA.md"), "utf8")).toContain("Google Lens");
    const job = order("requirements");
    expect([job.project, job.plan_for]).toEqual([i.project, "product"]);
    expect(sentence).toContain("Ida");
  });

  it("pressing run twice in a row creates one project", async () => {
    const k = addIdea("ventures", IDEA, new Date().toISOString())!;
    const [first, second] = await Promise.all([runIdea(k), runIdea(k)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(readdirSync(join(t.tmp, "projects")).filter((f) => !f.startsWith("."))).toHaveLength(1);
  });

  it("a research idea cannot replace an active project by name", async () => {
    const k = addIdea("ventures", { ...IDEA, title: config().product }, new Date().toISOString())!;
    expect(await runIdea(k)).toBeNull();
    expect(allIdeas()[k].project).toBeUndefined();
  });

  it("a missing folder in the queue returns to the founder without blocking the next project", async () => {
    buildProduct("product", join(t.tmp, "repo"));
    saveUnit("product", { ...unitState("product"), order_open: true });
    const first = addIdea("ventures", IDEA, "2031-01-01T10:00:00+07:00")!;
    const second = addIdea("ventures", { ...IDEA, title: "Book club" }, "2031-01-01T11:00:00+07:00")!;
    for (const k of [first, second]) expect(await runIdea(k)).toContain("building right now");
    renameSync(allIdeas()[first].project!, join(t.tmp, "moved"));
    expect(await nextIdea()).toContain("Book club");
    expect(allIdeas()[first].status).toBe("new");
    expect(allIdeas()[second].status).toBe("started");
    expect(order("requirements").project).toBe(allIdeas()[second].project);
  });

  it("an idea waits while engineering builds and starts afterwards", async () => {
    buildProduct("product", join(t.tmp, "repo"));
    const st = unitState("product");
    st.order_open = true;
    saveUnit("product", st);
    const k = addIdea("ventures", IDEA, new Date().toISOString())!;
    expect(await runIdea(k)).toContain("building right now");
    expect(allIdeas()[k].status).toBe("waiting");
    expect(await nextIdea()).toContain("starts");
    expect(allIdeas()[k].status).toBe("started");
  });

  it("the CEO proposes a new project; the founder hears of it and decides", async () => {
    const st = state();
    await applyAnswer(config(), st, answer({ proposals: [{ ...IDEA, expected_revenue: "10 restaurants at 19 €" }, { ...IDEA, title: "" }] }) as unknown as CeoAnswer, "b", null);
    const [k, i] = Object.entries(allIdeas())[0];
    expect([k, i.source, i.status, i.ceo_note]).toEqual(["menu-translator", "ceo", "new", "My own proposal."]);
    expect(told.at(-1)).toContain('Decision: The CEO proposes a new project: "Menu translator". Restaurants translate their menu');
    expect((st.notes ?? []).join(" ")).toContain('Proposal "" not taken');
    // nobody else is woken to assess its own proposal
    expect(readInbox("ceo").some((m) => m.text.includes("New idea"))).toBe(false);
  });

  it("a company with its CEO alone: a project the founder runs is the CEO's to plan and build", async () => {
    for (const u of Object.values(t.units)) (u as { active: boolean }).active = false;
    t.config({ units: t.units });
    const k = addIdea("ceo", IDEA, new Date().toISOString())!;
    expect(await runIdea(k)).toContain("the CEO plans and builds it");
    const i = allIdeas()[k];
    expect(i.status).toBe("started");
    const told = readInbox("ceo").at(-1)!;
    expect(told.wake).toBe(true);
    expect(told.text).toContain(`chose to run "Menu translator": project folder ${i.project}`);
    expect(told.text).toContain('field plan, product "Menu translator"');
  });

  it("finance books costs and income once", async () => {
    assign("finance", "Book the costs.\n\nDone when: booked.");
    const b = [{ date: "2031-11-01", kind: "expense", amount: 20, currency: "usd", what: "Codex subscription", evidence: "Invoice", recurring: "monthly" },
      { date: "2031-11-12", kind: "income", amount: 79, currency: "EUR", what: "Pilot customer", evidence: "Stripe", recurring: null },
      { date: "no date", kind: "expense", amount: 5, currency: "EUR", what: "x", evidence: "", recurring: null }];
    await block("finance", { answer: unitAnswer({ ideas: [], bookings: b }) });
    await block("finance", { answer: unitAnswer({ ideas: [], bookings: b.slice(0, 1) }) }, "continue", "continue");
    const all = bookings();
    expect(all.length).toBe(2);
    expect(months(all)).toEqual([{ month: "2031-11", income: { EUR: 79 }, expenses: { USD: 20 } }]);
    expect((unitState("finance").notes ?? []).join(" ")).toContain("not taken");
  });
});
