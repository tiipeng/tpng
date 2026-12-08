import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCEPTANCE_ROUNDS, buildplanFiles, milestones, planState, planText, REVIEW_ROUNDS, reviewText } from "./buildplan.js";
import { doneCheck } from "./company/done-check.js";
import { forSale } from "./company/products.js";
import { ceoDue, runCeoBlock } from "./ceo/block.js";
import { messenger, save as saveCeo, state as ceoState } from "./ceo/settings.js";
import { CEO, first } from "../scheduler/rules.js";
import { answer, latestRun, setUpCompany, unitAnswer, type TestCompany } from "../testing/company.js";
import { runBlock, unitDue } from "./units/block.js";
import { deliver, readInbox } from "./units/messages.js";
import { assign, buildProduct, order, planProduct, writeOrder } from "./units/orders.js";
import { home, saveUnit, settings, unitState } from "./units/settings.js";

// Build plan: engineering builds by docs/STORIES.md to the end, review checks every milestone, the CEO only on call.

const story = (nr: number, status: string) => `### S-${String(nr).padStart(3, "0")} Something\nAcceptance:\n- [browser] works.\nStatus: ${status}\n\n`;

function planTextOf(m1: string[] = ["done"], m2: string[] = [], reviewed1 = false, reviewed2 = false): string {
  let text = `# Build plan: Club\n\n## M1 Core flow\nReviewed: ${reviewed1 ? "yes (date, evidence)" : "no"}\n\n`;
  text += m1.map((s, i) => story(i + 1, s)).join("");
  if (m2.length) {
    text += `## M2 Everyday\nReviewed: ${reviewed2 ? "yes" : "no"}\n\n`;
    text += m2.map((s, i) => story(i + 10, s)).join("");
  }
  return text + "## Later\n### S-099 Something\nStatus: todo\n";
}

describe("reading the plan", () => {
  it("counts stories per milestone and ignores later", () => {
    const ms = milestones(planTextOf(["done", "todo", "dropped"], ["doing"]));
    expect(ms.map((m) => [m.name, m.stories, m.reviewed])).toEqual([["M1", ["done", "todo", "dropped"], false], ["M2", ["doing"], false]]);
  });

  it("the product is done only when every milestone is reviewed", () => {
    const folder = join(process.env.TMPDIR ?? "/tmp", `avs-plan-${process.pid}`);
    mkdirSync(join(folder, "docs"), { recursive: true });
    writeFileSync(join(folder, "docs", "STORIES.md"), planTextOf(["done", "dropped"]));
    const s = planState(folder);
    expect([s.finished, s.to_review, s.open, s.done, s.stories]).toEqual([false, ["M1"], 0, 1, 1]);
    writeFileSync(join(folder, "docs", "STORIES.md"), planTextOf(["done"], [], true));
    expect(planState(folder).finished).toBe(true);
    rmSync(folder, { recursive: true, force: true });
  });

  it("the reviewed line may be in English or German", () => {
    // a project written in German may still say "Geprüft: ja"
    const ms = milestones("## M1 Core\nReviewed: yes (date)\n### S-001 A\nStatus: done\n## M2 More\nGeprüft: ja\n### S-002 B\nStatus: done\n## M3 Rest\nReviewed: no\n");
    expect(ms.map((m) => m.reviewed)).toEqual([true, true, false]);
    expect(ms[0].titles).toEqual(["S-001 A"]);
  });

  it("no plan is not done", () => {
    const s = planState("/not/there");
    expect(s.exists || s.finished).toBe(false);
    expect(planText(s)).toContain("No build plan yet");
  });
});

let t: TestCompany;
let told: string[];
const savedSkills = { ...buildplanFiles };

function setUpBuild(): void {
  t = setUpCompany(true);
  t.initRepo();
  Object.assign(t.units.product, { title: "Engineering", projects: true, strand: "engineering" });
  Object.assign(t.units.review, { work_folder: join(t.tmp, "repo"), projects: true, wake: "on_call", strand: "engineering" });
  t.config({ units: t.units, language: "German" });
  const skills = join(t.tmp, "skills");
  mkdirSync(join(skills, "build-loop"), { recursive: true });
  writeFileSync(join(skills, "build-loop", "SKILL.md"), "---\nname: build-loop\n---\n");
  buildplanFiles.skills = skills;
  told = [];
  messenger.notify = (text) => {
    told.push(text);
  };
  expect(buildProduct("product")).toContain("Your order is with");
}

function tearDownBuild(): void {
  Object.assign(buildplanFiles, savedSkills);
  t.restore();
}

const v = (name: string) => settings()[1][name];
const due = (name: string) => unitDue(name, v(name), unitState(name));
async function block(name: string, step: Record<string, unknown>, kind = "order", trigger = "New order"): Promise<void> {
  t.plan(step);
  await runBlock(name, kind, trigger);
}
const stories = (text: string) => ({ write: { "repo/docs/STORIES.md": text } });

describe("building", () => {
  beforeEach(setUpBuild);
  afterEach(tearDownBuild);

  it("keeps building until the plan is done, not until it says so", async () => {
    await block("product", { ...stories(planTextOf(["done", "todo"])), answer: unitAnswer({ goal: { state: "done", proof: "finished" } }) });
    const st = unitState("product");
    expect(st.order_open && st.continue).toBe(true);
    expect((st.notes ?? []).join(" ")).toContain("not done yet");
    expect(due("product")?.[0]).toBe("continue");
    expect(readInbox("ceo"), "the CEO is not disturbed").toEqual([]);
    expect(existsSync(join(t.tmp, "repo", ".agents", "skills", "build-loop", "SKILL.md"))).toBe(true);
    expect(readFileSync(join(t.tmp, "repo", ".git", "info", "exclude"), "utf8")).toContain(".agents/");
  });

  it("the prompt speaks of the plan, not of CEO orders", async () => {
    expect(due("product")?.[1]).toContain("New order from the shell");
    await block("product", { ...stories(planTextOf(["todo"])), answer: unitAnswer() });
    const prompt = readFileSync(join(latestRun(t.tmp, "product"), "prompt.md"), "utf8");
    expect(prompt).toContain("Your order holds until the product is done");
    expect(prompt).toContain("You are Ben, Engineering at Example Studio");
    expect(prompt, "no founder name in the text engineering gets").not.toContain("Robin");
    expect(prompt).toContain("in German");
    expect(prompt).not.toContain("Then the shell wakes the CEO");
    expect(t.calls().at(-1)!.join(" ")).toContain("schema.json");
    expect(readFileSync(join(t.tmp, "b_product", "ORDER.md"), "utf8")).toContain("# Order from the shell");
  });

  it("a finished milestone goes to review once, and the report wakes engineering", async () => {
    const working = unitAnswer({ status: "continue", results: [{ what: "S-001", evidence: "test green" }], goal: { state: "open", proof: "" } });
    await block("product", { ...stories(planTextOf(["done", "done"], ["todo"])), answer: working });
    const job = order("review");
    expect(job.new).toBe(true);
    expect(job.text).toContain("Review milestone M1");
    expect([job.source, job.report_to]).toEqual(["shell", "product"]);
    expect(due("review")?.[0]).toBe("order");
    const stamp = (unitState("product") as Record<string, unknown>).review_requested;
    saveUnit("review", { ...unitState("review") });
    // the same state: no second order
    assign("review", "something_else", { source: "shell", report_to: "product" });
    await block("product", { answer: working }, "continue", "continue");
    expect(order("review").text).toBe("something_else");
    expect((unitState("product") as Record<string, unknown>).review_requested).toBe(stamp);
    // review reports to engineering, not to the CEO
    assign("review", reviewText(join(t.tmp, "repo"), "M1", null), { source: "shell", report_to: "product", project: join(t.tmp, "repo") });
    // the shell reads the result in the plan itself, not in the reviewer's words
    let asked = 0;
    doneCheck.check = async () => {
      asked++;
      return { done: true, missing: "" };
    };
    await block("review", { answer: unitAnswer({ goal: { state: "done", proof: "M1 reviewed" } }) });
    expect(unitState("review").order_open).toBe(true);
    expect((unitState("review").notes ?? []).join(" ")).toContain('neither "Reviewed: yes (date, evidence)" nor a recorded defect');
    writeFileSync(join(t.tmp, "repo", "docs", "STORIES.md"), planTextOf(["done", "done"], ["todo"], true));
    await block("review", { answer: unitAnswer({ goal: { state: "done", proof: "M1 reviewed" } }) }, "continue", "continue");
    expect(unitState("review").order_open).toBeFalsy();
    expect(asked).toBe(0);
    expect(readInbox("ceo")).toEqual([]);
    const toBen = readInbox("product");
    expect(toBen.length && toBen.at(-1)!.wake && toBen.at(-1)!.text.includes("M1 reviewed")).toBe(true);
  });

  it("the second review round of a milestone is the last and records only what stops a customer", async () => {
    const working = unitAnswer({ status: "continue", results: [{ what: "S-001", evidence: "test green" }], goal: { state: "open", proof: "" } });
    await block("product", { ...stories(planTextOf(["done", "done"], ["todo"])), answer: working });
    expect(order("review").text).not.toContain("the last one");
    // review found a defect, engineering fixed it: a new state of the code, the second round
    writeFileSync(join(t.tmp, "repo", "app.py"), "x = 2\n");
    t.git("repo", "commit", "-qam", "fix");
    await block("product", { answer: working }, "continue", "continue");
    expect(order("review").text).toContain("review round 2 of at most 2 for milestone M1, the last one");
    expect(order("review").text).toContain("## Later");
    expect(reviewText(join(t.tmp, "repo"), "M2", null, 3)).toContain("the last one");
  });

  it("after the last round the shell counts the milestone as reviewed instead of a third round", async () => {
    const working = unitAnswer({ status: "continue", results: [{ what: "S-001", evidence: "test green" }], goal: { state: "open", proof: "" } });
    const commit = async (n: number) => {
      writeFileSync(join(t.tmp, "repo", "app.py"), `x = ${n}\n`);
      t.git("repo", "commit", "-qam", `fix ${n}`);
      await block("product", { answer: working }, "continue", "continue");
    };
    await block("product", { ...stories(planTextOf(["done", "done"], ["todo"])), answer: working });
    await commit(2);
    const last = order("review").text;
    expect(last).toContain(`review round ${REVIEW_ROUNDS} of at most ${REVIEW_ROUNDS}`);
    // engineering commits other work while the last review still runs: the review is not cut short
    await commit(3);
    expect(order("review").text).toBe(last);
    expect(planState(join(t.tmp, "repo")).to_review).toEqual(["M1"]);
    // the last review is over, engineering fixed what it recorded: no third round, the milestone counts as reviewed
    writeOrder("review", { ...order("review"), new: false });
    await commit(4);
    expect(order("review").text).toBe(last);
    const s = planState(join(t.tmp, "repo"));
    expect([s.to_review, s.milestones[0].reviewed]).toEqual([[], true]);
    expect((unitState("product").notes ?? []).join(" ")).toContain("the shell counts it as reviewed");
    expect(unitState("product").continue, "M2 is still open, engineering goes on").toBe(true);
  });

  it("waits for review when everything is built", async () => {
    await block("product", { ...stories(planTextOf(["done"])), answer: unitAnswer() });
    const st = unitState("product");
    expect(st.order_open).toBe(true);
    expect(st.continue).toBe(false);
    expect(order("review").new).toBe(true);
  });

  it("done when reviewed, and the founder hears of it", async () => {
    await block("product", { ...stories(planTextOf(["done"], [], true)), answer: unitAnswer() });
    const st = unitState("product");
    expect(st.order_open || st.continue).toBeFalsy();
    expect(t.told().at(-1)).toContain("is done");
    expect(readInbox("ceo").filter((m) => m.wake)).toEqual([]);
  });

  it("blocked asks the CEO, who wakes only then", async () => {
    t.config({ ceo_on_call: true, founder_run_minutes: 0 });
    const st = ceoState();
    st.next_due = new Date(0).toISOString();
    saveCeo(st);
    expect(ceoDue(ceoState()), "on call only: no wake-up call").toBeNull();
    await block("product", { ...stories(planTextOf(["todo"])), answer: unitAnswer({ goal: { state: "blocked", proof: "Which domain?" } }) });
    const unit = unitState("product");
    expect(unit.order_open).toBe(true);
    expect(unit.continue).toBe(false);
    const question = readInbox("ceo").at(-1)!;
    expect(question.wake).toBe(true);
    expect(question.text).toContain("Which domain?");
    expect(question.text).toContain("budget, an approval or a new idea");
    expect(ceoDue(ceoState())?.[0]).toBe("on_call");
    // the CEO's answer comes as a message; an order does not replace the build plan
    expect(assign("product", "Take demo.studio.example.")).toContain("went to");
    expect(order("product").buildplan).toBe(true);
    expect(due("product")?.[0]).toBe("message");
  });

  it("the CEO on call gets a slim block", async () => {
    t.config({ ceo_on_call: true });
    deliver("product", "ceo", "Which domain should the app get?", true);
    t.plan({ answer: answer() });
    await runCeoBlock("on_call", "product asks you");
    const prompt = readFileSync(join(latestRun(t.tmp, "ceo"), "prompt.md"), "utf8");
    expect(prompt).toContain("Which domain should the app get?");
    expect(prompt).toContain("You are on call");
    for (const old of ["## Challenge", "Situation report", "Metrics:"]) expect(prompt).not.toContain(old);
  });

  it("a CEO that is not on call is not told to stay out of the work", async () => {
    // an AI employee does the job itself: the coordinator's "do not build or plan anything yourself" would forbid it that
    t.config({ person: "Lena" });
    t.plan({ answer: answer() });
    await runCeoBlock("continue", "Continue");
    const prompt = readFileSync(join(latestRun(t.tmp, "ceo"), "prompt.md"), "utf8");
    expect(prompt).not.toContain("You are on call");
    expect(prompt).not.toContain("Do not build");
  });

  it("the CEO on call still hears the founder", () => {
    t.config({ ceo_on_call: true });
    t.writeFounder("How is it going?");
    expect(ceoDue(ceoState())?.[0]).toBe("founder");
    expect(first(CEO, { continue: true })[2]).toBe("ceo_founder");
  });
});

describe("planning by the requirements engineer", () => {
  beforeEach(() => {
    setUpBuild();
    saveUnit("product", {});
    mkdirSync(join(t.tmp, "b_product"), { recursive: true });
    rmSync(join(home(), "product_order.json"), { force: true });
    t.units.requirements = { active: true, person: "Ida", title: "Requirements", strand: "engineering", memory: join(t.tmp, "b_requirements"),
      work_folder: join(t.tmp, "repo"), projects: true, priority: 3 };
    t.config({ units: t.units });
    expect(planProduct("product")).toContain("Your order is with Ida");
  });
  afterEach(tearDownBuild);

  const file = (name: string, text: string) => {
    mkdirSync(dirname(join(t.tmp, "repo", name)), { recursive: true });
    writeFileSync(join(t.tmp, "repo", name), text);
  };

  it("a ready plan starts engineering", async () => {
    expect(order("requirements").plan_for).toBe("product");
    expect(due("product"), "engineering waits for the plan").toBeNull();
    file("docs/BRIEF.md", "# Brief\n");
    file("docs/STORIES.md", "# Build plan\nAccepted: no\n\n" + planTextOf(["todo", "todo"]).slice("# Build plan: Club\n\n".length));
    await block("requirements", { answer: unitAnswer({ results: [{ what: "Plan", evidence: "docs" }], goal: { state: "done", proof: "brief and plan" } }) });
    expect(unitState("requirements").order_open).toBeFalsy();
    const ben = order("product");
    expect(ben.new && ben.buildplan).toBe(true);
    expect(ben.text).toContain("written by Ida (the requirements engineer)");
    expect(ben.text).toContain("Accepted: yes");
    expect(t.told().at(-1)).toContain("2 user stories in 1 milestones");
    expect(readInbox("ceo").filter((m) => m.wake)).toEqual([]);
  });

  it("the project comes with the order, not from the configuration", () => {
    const other = join(t.tmp, "projects", "second");
    mkdirSync(other, { recursive: true });
    delete t.units.product.work_folder;
    t.config({ units: t.units });
    buildProduct("product", other);
    expect(order("product").project).toBe(other);
    expect(settings()[1].product.work_folder).toBe(other);
    expect(order("product").text).toContain(other);
  });

  it("a plan without a brief is not done", async () => {
    file("docs/STORIES.md", "Accepted: no\n" + planTextOf(["todo"]));
    await block("requirements", { answer: unitAnswer({ results: [{ what: "Plan", evidence: "docs" }], goal: { state: "done", proof: "finished" } }) });
    const st = unitState("requirements");
    expect(st.order_open && st.continue).toBe(true);
    expect((st.notes ?? []).join(" ")).toContain("docs/BRIEF.md");
    expect(order("product")).toEqual({});
  });

  it("a CEO order does not replace the plan job", async () => {
    await block("requirements", { answer: unitAnswer({ status: "continue", results: [{ what: "Brief", evidence: "x" }], goal: { state: "open", proof: "" } }) });
    expect(assign("requirements", "The customer also wants vouchers.")).toContain("went to");
    expect(order("requirements").plan_for).toBeTruthy();
  });

  it("the acceptance comes after review, then it is done", async () => {
    file("docs/BRIEF.md", "# Brief\n");
    buildProduct("product");
    file("docs/STORIES.md", "# Build plan\nAccepted: no\n\n## M1 Core\nReviewed: yes (today)\n### S-001 A\nStatus: done\n");
    await block("product", { answer: unitAnswer({ results: [{ what: "S-001", evidence: "green" }] }) });
    const st = unitState("product");
    expect(st.order_open).toBe(true);
    expect(st.continue, "waits for the acceptance").toBe(false);
    const job = order("requirements");
    expect(job.acceptance && job.new).toBe(true);
    expect(job.report_to).toBe("product");
    // the requirements engineer reports done without writing anything: does not count
    await block("requirements", { answer: unitAnswer({ goal: { state: "done", proof: "fine" } }) });
    expect(unitState("requirements").order_open).toBe(true);
    file("docs/STORIES.md", "# Build plan\nAccepted: yes (today, everything reviewed)\n\n## M1 Core\nReviewed: yes\n### S-001 A\nStatus: done\n");
    await block("requirements", { answer: unitAnswer({ goal: { state: "done", proof: "accepted" } }) }, "continue", "continue");
    expect(unitState("requirements").order_open).toBeFalsy();
    const toBen = readInbox("product").at(-1)!;
    expect(toBen.wake).toBe(true);
    expect(toBen.text).toContain("accepted the product");
    await block("product", { answer: unitAnswer() }, "message", "Message");
    expect(t.told().at(-1)).toContain("is done");
    expect(unitState("product").order_open).toBeFalsy();
  });
  it("after the last acceptance round the shell counts the product as accepted instead of a third round", async () => {
    writeFileSync(join(t.tmp, "for_sale.json"), "{}");
    file("docs/BRIEF.md", "# Brief\n");
    buildProduct("product");
    file("docs/STORIES.md", "# Build plan\nAccepted: no\n\n## M1 Core\nReviewed: yes (today)\n### S-001 A\nStatus: done\n");
    const commit = async (n: number) => {
      file("app.py", `x = ${n}\n`);
      t.git("repo", "add", "-A");
      t.git("repo", "commit", "-qm", `fix ${n}`);
      await block("product", { answer: unitAnswer() }, "continue", "continue");
    };
    await commit(1);
    expect(order("requirements").text).not.toContain("the last one");
    // the first acceptance found gaps, engineering built them: the second round is the last
    writeOrder("requirements", { ...order("requirements"), new: false });
    await commit(2);
    const last = order("requirements").text;
    expect(last).toContain(`acceptance round ${ACCEPTANCE_ROUNDS} of at most ${ACCEPTANCE_ROUNDS}, the last one`);
    // the last acceptance still runs: it is not cut short
    await commit(3);
    expect(order("requirements").text).toBe(last);
    expect(planState(join(t.tmp, "repo")).accepted).toBe(false);
    // it is over and engineering fixed what it recorded: no third round, the product counts as accepted and is for sale
    writeOrder("requirements", { ...order("requirements"), new: false });
    await commit(4);
    expect(order("requirements").text).toBe(last);
    expect(planState(join(t.tmp, "repo")).finished).toBe(true);
    expect(unitState("product").order_open).toBeFalsy();
    expect(Object.keys(forSale())).toEqual([join(t.tmp, "repo")]);
    expect(readInbox("ceo").map((m) => m.text).join(" ")).toContain(`passed its ${ACCEPTANCE_ROUNDS} acceptance rounds`);
  });
});

