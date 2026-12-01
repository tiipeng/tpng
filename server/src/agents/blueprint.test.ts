import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentials } from "@avs/core";
import type { CeoAnswer } from "@avs/shared";
import { applyAnswer } from "./ceo/answer.js";
import { config, messenger, state as ceoState } from "./ceo/settings.js";
import { forSale } from "./company/products.js";
import { checkSales, saleDelivery, sales, stripeSales } from "./company/stripe-sales.js";
import { allIdeas } from "./ideas.js";
import { runBlock, unitDue } from "./units/block.js";
import { readInbox } from "./units/messages.js";
import { assign, order, runIdea } from "./units/orders.js";
import { settings, unitState } from "./units/settings.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../testing/company.js";

// The blueprint in one walk: an idea becomes a product that a stranger buys and receives, and at every handoff the shell
// itself wakes the next one. The founder's only steps are pressing "run" on the idea; the CEO only gives the order that
// makes the product sellable. Agents are played by the test runtime; Stripe and the mail are stand-ins.

const IDEA = { title: "Menu translator", idea: "Restaurants translate their menu for tourists.", who_pays: "Restaurants, 19 € once",
  why_now: "travel boom", smallest_test: "a page with a download", risks: "free apps", evidence_links: "https://example.org" };

let t: TestCompany;
const savedStripe = { ...stripeSales };
const savedDelivery = { ...saleDelivery };

beforeEach(() => {
  t = setUpCompany(true);
  Object.assign(t.units.ventures, { fields: ["ideas"], strand: "research" });
  Object.assign(t.units.product, { title: "Engineering", projects: true, strand: "engineering", wake: "order" });
  Object.assign(t.units.review, { projects: true, wake: "on_call", strand: "engineering" });
  t.units.requirements = { active: true, person: "Ida", title: "Requirements", memory: join(t.tmp, "b_requirements"), projects: true,
    strand: "engineering", wake: "order", priority: 3 };
  t.config({ units: t.units });
  writeFileSync(join(t.tmp, "for_sale.json"), "{}"); // nothing is for sale yet
  messenger.notify = () => undefined;
});
afterEach(() => {
  Object.assign(stripeSales, savedStripe);
  Object.assign(saleDelivery, savedDelivery);
  t.restore();
});

const due = (name: string) => unitDue(name, settings()[1][name], unitState(name));
/** Who of the units would work next, as the scheduler sees it. */
const whoIsDue = () => Object.keys(settings()[1]).filter((n) => due(n)?.[0] && ["order", "message"].includes(due(n)![0]));

async function work(name: string, files: Record<string, string>, extra: Record<string, unknown> = {}): Promise<void> {
  const [kind, trigger] = due(name) ?? ["continue", "continue"];
  for (const [f, text] of Object.entries(files)) { // what the agent writes in its block (the test runtime would append)
    mkdirSync(dirname(join(t.tmp, f)), { recursive: true });
    writeFileSync(join(t.tmp, f), text);
  }
  t.plan({ answer: unitAnswer({ goal: { state: "done", proof: "see files" }, ...extra }) });
  await runBlock(name, kind, trigger);
}

describe("the blueprint", () => {
  it("from an idea to a delivered sale, with the founder pressing run once", async () => {
    // 1. research hands in an idea; the CEO is woken to assess it, the founder presses run
    assign("ventures", "Find an idea.\n\nDone when: one idea.");
    await work("ventures", {}, { ideas: [IDEA], bookings: [] });
    expect(readInbox("ceo").some((m) => m.wake && m.text.includes("New idea"))).toBe(true);
    const k = Object.keys(allIdeas())[0];
    await runIdea(k);
    const project = allIdeas()[k].project!;
    const at = (f: string) => join(relative(t.tmp, project), f);

    // 2. requirements writes brief and build plan; engineering starts by itself
    expect(whoIsDue()).toEqual(["requirements"]);
    await work("requirements", {
      [at("docs/BRIEF.md")]: "# Brief\nA menu translator.\n",
      [at("docs/STORIES.md")]: "# Build plan\nAccepted: no\n\n## M1 Core\nReviewed: no\n\n### S-001 Translate\nStatus: todo\n",
    });
    expect(order("product").new).toBe(true);

    // 3. engineering builds the milestone; review is asked by the shell
    expect(whoIsDue()).toContain("product");
    await work("product", { [at("docs/STORIES.md")]: "# Build plan\nAccepted: no\n\n## M1 Core\nReviewed: no\n\n### S-001 Translate\nStatus: done\n" },
      { status: "continue", goal: { state: "open", proof: "" }, results: [{ what: "S-001", evidence: "tests green" }] });
    expect(order("review").new).toBe(true);

    // 4. review passes the milestone; its report wakes engineering, which asks requirements to accept
    expect(whoIsDue()).toContain("review");
    await work("review", { [at("docs/STORIES.md")]: "# Build plan\nAccepted: no\n\n## M1 Core\nReviewed: yes (today, all criteria)\n\n### S-001 Translate\nStatus: done\n" });
    expect(whoIsDue()).toContain("product");
    await work("product", {});
    expect(order("requirements").acceptance).toBe(true);

    // 5. requirements accepts; the product is for sale and everyone who sells hears of it
    expect(whoIsDue()).toContain("requirements");
    await work("requirements", { [at("docs/STORIES.md")]: "# Build plan\nAccepted: yes (today)\n\n## M1 Core\nReviewed: yes (today)\n\n### S-001 Translate\nStatus: done\n" });
    expect(whoIsDue()).toContain("product"); // the acceptance wakes engineering, which closes its order
    await work("product", {});
    expect(unitState("product").order_open).toBeFalsy();
    expect(Object.keys(forSale())).toEqual([project]);
    expect(readInbox("ceo").some((m) => m.wake && m.text.includes("ready to sell"))).toBe(true);
    expect(readInbox("sales").some((m) => m.text.includes("ready to sell"))).toBe(true);

    // 6. the CEO has engineering write sale.json with the payment link finance made; nobody else is needed
    await applyAnswer(config(), ceoState(), answer({ orders: [{ to: "product", text: "Make the menu translator sellable: sale.json with "
      + "the payment link https://buy.stripe.com/test_menu and the guide.", done_when: "sale.json names the link and the guide." }] }) as unknown as CeoAnswer, "b", "wake_up");
    expect(whoIsDue()).toContain("product");
    mkdirSync(join(project, "deliver"), { recursive: true });
    writeFileSync(join(project, "deliver", "guide.pdf"), "%PDF-1.4 guide");
    await work("product", { [at("sale.json")]: JSON.stringify({ payment_link: "https://buy.stripe.com/test_menu",
      message: "Here is your menu translator. Start with page 2 of the guide.", files: ["deliver/guide.pdf"] }) });

    // 7. a stranger pays; the shell delivers by itself and tells the CEO and the founder
    const sent: string[] = [];
    credentials.get = (name) => (name === "stripe-read" ? "rk_test_x" : null);
    stripeSales.linkUrl = async () => "https://buy.stripe.com/test_menu";
    saleDelivery.send = async (to) => {
      sent.push(to);
      return "re_1";
    };
    stripeSales.lastCheck = 0;
    stripeSales.page = async () => ({ data: [], has_more: false });
    await checkSales(); // the first reading takes in earlier sales quietly
    stripeSales.lastCheck = 0;
    stripeSales.page = async () => ({ data: [{ id: "cs_1", created: Math.floor(Date.now() / 1000), payment_status: "paid", amount_total: 1900,
      currency: "eur", customer_details: { email: "buyer@example.com" }, payment_link: "plink_menu",
      line_items: { data: [{ description: "Menu translator" }] } }], has_more: false });
    expect(await checkSales()).toBe(1);
    expect(sent).toEqual(["buyer@example.com"]);
    expect(sales().cs_1.delivered).toBeTruthy();
  });
});
