import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentials, paths } from "@avs/core";
import { companyProjects, projectAddress } from "@avs/hosting";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { readInbox } from "../units/messages.js";
import { outsideModel } from "../../oversight/outside-view.js";
import { dueProduct, lookAtProduct, resetProductViews } from "../../oversight/product-view.js";
import { outsideViews, projectOverviewLines, projectStatuses, productStats, refreshProductStats, saleSetup } from "./products.js";
import { checkSales, saleDelivery, sales, stripeSales } from "./stripe-sales.js";
import { projectRound } from "./watchdog.js";

// A product with a sale.json sells itself: the shell mails every buyer of its payment link right away, and the product
// card shows page, visits, sales and posts per product.

let t: TestCompany;
let repo: string;
const saved = { ...stripeSales };
const savedDelivery = { ...saleDelivery };
const savedOutside = { ...outsideModel };
let pages: Record<string, unknown>[][];
let sent: { to: string; subject: string; text: string; files: string[] }[];
const now = () => Math.floor(Date.now() / 1000);
const session = (id: string, email: string, link = "plink_1") => ({ id, created: now() - 60, payment_status: "paid", amount_total: 1900,
  currency: "eur", customer_details: { email }, payment_link: link, line_items: { data: [{ description: "Invoice helper" }] } });
const setup = (fields: Record<string, unknown>) => writeFileSync(join(repo, "sale.json"), JSON.stringify(fields));

beforeEach(async () => {
  t = setUpCompany(true);
  repo = join(t.tmp, "repo");
  companyProjects.root = () => t.tmp; // the example product is one of the company's own projects, with its own page
  mkdirSync(join(repo, "deliver"), { recursive: true });
  writeFileSync(join(repo, "deliver", "guide.pdf"), "%PDF-1.4 guide");
  pages = [];
  sent = [];
  credentials.get = (name) => (name === "stripe-read" ? "rk_test_x" : null);
  stripeSales.lastCheck = 0;
  stripeSales.page = async () => ({ data: pages.shift() ?? [], has_more: false });
  stripeSales.linkUrl = async (_key, id) => (id === "plink_1" ? "https://buy.stripe.com/test_abc" : "https://buy.stripe.com/other");
  saleDelivery.send = async (to, subject, text, files) => {
    sent.push({ to, subject, text, files: files.map(([n]) => n) });
    return "re_1";
  };
  await checkSales(); // the first reading takes in earlier sales quietly
  stripeSales.lastCheck = 0;
});
afterEach(() => {
  Object.assign(stripeSales, saved);
  Object.assign(saleDelivery, savedDelivery);
  Object.assign(outsideModel, savedOutside);
  resetProductViews();
  t.restore();
});

describe("sale.json", () => {
  it("is checked: a Stripe payment link, a real message and files inside the project", () => {
    expect(saleSetup(repo)).toBeNull();
    setup({ payment_link: "https://example.com/pay", message: "Your guide is attached, read page 2 first." });
    expect(saleSetup(repo)).toContain("Stripe payment link");
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Thanks!" });
    expect(saleSetup(repo)).toContain("message");
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Your guide is attached, read page 2 first.", files: ["../secret.txt"] });
    expect(saleSetup(repo)).toContain("missing");
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Your guide is attached, read page 2 first.", files: ["deliver/guide.pdf"] });
    expect(saleSetup(repo)).toMatchObject({ files: ["deliver/guide.pdf"], subject: "Your purchase: Invoice helper" });
  });
});

describe("automatic delivery", () => {
  it("recovers previously observed open sessions without delivering older historical payments", async () => {
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Here it is. Read the guide first." });
    writeFileSync(join(paths.state, "stripe_sales.json"), JSON.stringify({ last: now(), sales: {} }));
    const previous = session("cs_previous", "buyer@example.com");
    const historical = session("cs_historical", "other@example.com");
    let isPaid = false;
    stripeSales.page = async (_key, after) => ({ data: [historical, { ...previous, payment_status: isPaid ? "paid" : "unpaid" }]
      .filter((x) => x.created > after), has_more: false });
    expect(await checkSales()).toBe(0);
    expect(sent).toHaveLength(0);
    stripeSales.lastCheck = 0;
    isPaid = true;
    expect(await checkSales()).toBe(1);
    stripeSales.lastCheck = 0;
    expect(await checkSales()).toBe(0);
    expect(Object.keys(sales())).toEqual(["cs_previous"]);
    expect(sent.map((mail) => mail.to)).toEqual(["buyer@example.com"]);
  });
  it("delivers a checkout paid after it was first seen, exactly once across a restart", async () => {
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Here it is. Read the guide first." });
    const paid = session("cs_later", "buyer@example.com");
    let isPaid = false;
    stripeSales.page = async (_key, after) => ({
      data: Number(paid.created) > after ? [{ ...paid, payment_status: isPaid ? "paid" : "unpaid" }] : [], has_more: false,
    });
    expect(await checkSales()).toBe(0);
    expect(sent).toHaveLength(0);
    stripeSales.lastCheck = 0; // a new process reads the persisted state
    isPaid = true;
    expect(await checkSales()).toBe(1);
    stripeSales.lastCheck = 0;
    expect(await checkSales()).toBe(0);
    expect(Object.keys(sales())).toEqual(["cs_later"]);
    expect(sent).toHaveLength(1);
  });
  it("mails the buyer of the product's payment link message and files, and tells the founder and the CEO", async () => {
    setup({ payment_link: "https://buy.stripe.com/test_abc", subject: "Your invoice helper", message: "Here it is. Read the guide first.",
      files: ["deliver/guide.pdf"] });
    pages = [[session("cs_1", "buyer@example.com")]];
    expect(await checkSales()).toBe(1);
    expect(sent).toEqual([{ to: "buyer@example.com", subject: "Your invoice helper", text: "Here it is. Read the guide first.", files: ["guide.pdf"] }]);
    expect(sales().cs_1).toMatchObject({ product_folder: repo });
    expect(sales().cs_1.delivered).toBeTruthy();
    expect(t.sent.some((s) => s.includes("The shell delivered Invoice helper to the buyer by mail with 1 file(s)"))).toBe(true);
    expect(readInbox("ceo").at(-1)!.text).toContain("Check whether anything else is owed");
  });

  it("delivers nothing for a link no product names, and says so when the mail fails", async () => {
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Here it is. Read the guide first." });
    pages = [[session("cs_2", "a@example.com", "plink_other")]];
    await checkSales();
    expect(sent).toEqual([]);
    expect(readInbox("ceo").at(-1)!.text).toContain("Make sure the customer gets what they paid for");
    saleDelivery.send = async () => {
      throw new Error("Resend 422: invalid");
    };
    stripeSales.lastCheck = 0;
    pages = [[session("cs_3", "b@example.com")]];
    await checkSales();
    expect(sales().cs_3.delivery_problem).toContain("Resend 422");
    expect(t.sent.some((s) => s.includes("Automatic delivery of Invoice helper failed"))).toBe(true);
  });
  it("a checkout a project created itself belongs to that project, which delivers it; the shell sends nothing", async () => {
    const folders = companyProjects.projectFolders;
    companyProjects.projectFolders = () => [repo];
    try {
      const own = (id: string, project: string) => ({ ...session(id, "c@example.com"), payment_link: null, metadata: { project } });
      pages = [[own("cs_4", "repo"), own("cs_5", "elsewhere")]];
      expect(await checkSales()).toBe(2);
      expect(sent).toEqual([]);
      expect(sales().cs_4).toMatchObject({ project: "repo", product_folder: repo });
      expect(sales().cs_5.product_folder).toBeUndefined();
      expect(t.sent.some((s) => s.includes("The project repo sold it through its own checkout; the project delivers it itself"))).toBe(true);
      expect(t.sent.some((s) => s.includes("It did not come through a payment link"))).toBe(true);
      expect(readInbox("ceo").at(-1)!.text).toContain("Make sure the customer gets what they paid for");
    } finally {
      companyProjects.projectFolders = folders;
    }
  });
});

describe("project overview", () => {
  it("a project nobody moves wakes the CEO once: built without a commit for days, or for sale without a plan step", () => {
    const club = join(t.tmp, "club");
    mkdirSync(join(club, "docs"), { recursive: true });
    writeFileSync(join(club, "docs", "STORIES.md"), "Accepted: no\n\n## M1 Core\nReviewed: no\n### S-001 A\nStatus: todo\n");
    writeFileSync(join(t.tmp, "projects.json"), JSON.stringify({ "Club app": club }));
    const commit = (daysAgo: number, msg: string) => {
      const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
      const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
      for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "--allow-empty", "-m", msg]]) spawnSync("git", args, { cwd: club, env });
    };
    commit(3, "Build plan");
    const club_ = () => projectStatuses({}, "2000-01-01").find((p) => p.name === "Club app")!;
    expect(club_().step).toBe("no commit for 3 days");
    expect(club_().still_days).toBe(3);
    expect(projectStatuses({}, "2000-01-01").find((p) => p.phase === "selling")!.no_plan).toBe(true);
    expect(projectOverviewLines({}, "2000-01-01").join("\n")).toContain("No plan has an open step for it.");

    expect(projectRound().sort()).toEqual(["Club app", "Invoice helper"]);
    const told = readInbox("ceo").filter((m) => m.text.startsWith("Project watch"));
    expect(told.every((m) => m.wake)).toBe(true);
    expect(told.map((m) => m.text).join("\n")).toContain("nobody has committed to it for 3 days");
    expect(projectRound(), "once per stretch").toEqual([]);

    // a commit ends the stretch, a plan step ends the other; a new stretch is reported again
    commit(0, "Story S-001");
    writeFileSync(join(paths.state, "ceo_plan.json"), JSON.stringify({ "Invoice helper": { goal: "First sale", state: "x",
      milestones: [{ nr: 1, what: "Sell", done_when: "paid", who: "sales", status: "open", evidence: "" }] } }));
    expect(club_().step).toBe("being built");
    expect(projectRound()).toEqual([]);
    commit(2, "Next story"); // HEAD is now two days old again: a new stretch
    expect(projectRound()).toEqual(["Club app"]);
  });

  it("shows per project whether it is being built or sells, with page, visits, sales, posts and the homepage link", async () => {
    const host = new URL(projectAddress(repo)).hostname;
    const club = join(t.tmp, "club");
    mkdirSync(join(club, "docs"), { recursive: true });
    writeFileSync(join(club, "docs", "STORIES.md"), "Accepted: no\n\n## M1 Core\nReviewed: no\n### S-001 A\nStatus: done\n### S-002 B\nStatus: todo\n");
    writeFileSync(join(t.tmp, "projects.json"), JSON.stringify({ "Club app": club }));
    productStats.read = async () => ({ [host]: 42, "other.example.com": 7 });
    productStats.homepage = async () => ["https://example.com/", `<a href="https://${host}/">Invoice helper</a>`];
    await refreshProductStats();
    let lines = projectOverviewLines({}, "2000-01-01").join("\n");
    expect(lines).toContain("- Club app: building, being built (1 of 2 stories, 0 of 1 milestones reviewed)");
    expect(lines).toContain(`Invoice helper: selling since`);
    expect(lines).toContain(`https://${host} · 42 visits · sales 0`);
    expect(lines).toContain("linked on the homepage");
    expect(lines).toContain("no sale.json: buyers are not served automatically");
    expect(lines).toContain("How: sale.json in the project folder");
    setup({ payment_link: "https://buy.stripe.com/test_abc", message: "Here it is. Read the guide first." });
    lines = projectOverviewLines({ cs_1: { time: "2031-01-02T10:00", amount: 1900, currency: "eur", product_folder: repo } }, "2000-01-01").join("\n");
    expect(lines).toContain("sales 1 (1 in 7 days, 19.00 EUR)");
    expect(lines).toContain("automatic delivery on, 0 file(s)");
    expect(lines).not.toContain("How:");
    expect(projectStatuses({}, "2000-01-01").map((p) => [p.name, p.phase])).toEqual([["Club app", "building"], ["Invoice helper", "selling"]]);
  });

  it("says when a product's page shows no way to pay, also through the pages it links", async () => {
    const page = projectAddress(repo);
    const html: Record<string, string> = { [page]: '<a href="/de/">German</a> <a href="/guide.pdf">Guide</a> <a href="https://other.example/">x</a>' };
    productStats.read = async () => ({});
    productStats.homepage = async () => ["https://example.com/", ""];
    productStats.page = async (u) => html[u] ?? "";
    await refreshProductStats();
    expect(projectOverviewLines({}, "2000-01-01").join("\n")).toContain("Its page shows no way to pay");
    expect(projectStatuses({}, "2000-01-01").find((p) => p.phase === "selling")!.payable).toBe(false);
    const first = projectStatuses({}, "2000-01-01").find((p) => p.phase === "selling")!.unpayable_since!;
    expect(projectOverviewLines({}, "2000-01-01").join("\n")).toContain(`no way to pay (seen so since ${first.slice(0, 16).replace("T", " ")})`);
    writeFileSync(join(paths.state, "product_stats.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(paths.state, "product_stats.json"), "utf8")),
      time: "2000-01-01T00:00" }));
    await refreshProductStats(); // still no way to pay: the first time stays
    expect(projectStatuses({}, "2000-01-01").find((p) => p.phase === "selling")!.unpayable_since).toBe(first);
    html[new URL("/de/", page).href] = '<form><script src="https://js.stripe.com/v3/"></script></form>';
    writeFileSync(join(paths.state, "product_stats.json"), JSON.stringify({ time: "2000-01-01T00:00", visits: {} })); // read again
    await refreshProductStats();
    expect(projectOverviewLines({}, "2000-01-01").join("\n")).not.toContain("no way to pay");
    expect(projectStatuses({}, "2000-01-01").find((p) => p.phase === "selling")!.unpayable_since).toBeNull();
    html[page] = ""; // a page that cannot be read keeps what was known
    writeFileSync(join(paths.state, "product_stats.json"), JSON.stringify({ time: "2000-01-01T00:00", visits: {}, payable: { [new URL(page).hostname]: true } }));
    await refreshProductStats();
    expect(projectStatuses({}, "2000-01-01").find((p) => p.phase === "selling")!.payable).toBe(true);
  });

  it("says when the homepage does not link a product, and asks the CEO what changes when a week brought no sale", async () => {
    productStats.read = async () => ({});
    productStats.homepage = async () => ["https://example.com/", "<a href=\"/about\">About</a>"];
    await refreshProductStats();
    const week = "2999-01-01"; // the product has been for sale longer than the last seven days
    expect(projectOverviewLines({}, week).join("\n")).toContain("the homepage does not link its page");
    expect(projectOverviewLines({}, week).join("\n")).not.toContain("No sale in the last");
    expect(projectOverviewLines({}, week, true).join("\n")).toContain("No sale in the last 7 days: what do you change so it sells, or do you stop it?");
    expect(projectOverviewLines({}, "2000-01-01", true).join("\n")).not.toContain("No sale in the last"); // not for sale a week yet
  });
});

describe("weekly outside view of a product", () => {
  it("a stranger looks at the product page once a week and the CEO gets what they saw", async () => {
    const asked: string[] = [];
    outsideModel.question = async (prompt) => {
      asked.push(prompt);
      return asked.length === 1 ? null : "Seen: a page about invoices. Elsewhere: three free tools.";
    };
    const nowTime = new Date();
    const p = dueProduct(nowTime)!;
    expect(p.name).toBe("Invoice helper");
    expect(await lookAtProduct(p, nowTime)).toBe(false); // the limit was reached: nothing stored, wait before the next try
    expect(dueProduct(nowTime)).toBeNull();
    resetProductViews();
    expect(await lookAtProduct(dueProduct(nowTime)!, nowTime)).toBe(true);
    expect(asked[1]).toContain(projectAddress(repo));
    expect(outsideViews()[repo].text).toContain("three free tools");
    expect(readInbox("ceo").at(-1)!.text).toContain("Outside view of Invoice helper");
    expect(readInbox("ceo").at(-1)!.wake).toBe(false);
    resetProductViews();
    expect(dueProduct(nowTime)).toBeNull(); // looked at this week
    expect(dueProduct(new Date(nowTime.getTime() + 8 * 86_400_000))?.name).toBe("Invoice helper");
    expect(projectOverviewLines({}, "2000-01-01").join("\n")).toContain("Outside view of");
  });
});
