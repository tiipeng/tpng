import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { paths, strftime } from "@avs/core";
import { machine, neighbours, placement, type Neighbour } from "./neighbours.js";
import { toPlist } from "./plist.js";
import { launchd } from "./services.js";
import { languageOf, askStart, goalOf, startCompany, type StartAnswers } from "./start.js";
import { scriptedPrompter } from "./prompt.js";
import { chooseLanguage, launch, makeCompany, readPage } from "./wizard.js";
import { writeWelcome } from "./welcome.js";
import { RUNTIMES } from "@avs/runtimes";
import { ceoFiles } from "@avs/server/agents/ceo/settings";

// A newcomer answers a few questions and gets a working company, without editing a single file.

let root: string;
const saved = { agents: launchd.agents, ...machine };
let busy: number[];
let keychain: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avs-start-"));
  // never this Mac's own launchd files, ports or keychain
  launchd.agents = join(root, "LaunchAgents");
  busy = [];
  keychain = [];
  machine.portBusy = (p) => busy.includes(p);
  machine.keychainUsed = (prefix) => keychain.includes(prefix);
});
afterEach(() => {
  launchd.agents = saved.agents;
  Object.assign(machine, { portBusy: saved.portBusy, keychainUsed: saved.keychainUsed });
  rmSync(root, { recursive: true, force: true });
});

/** Another installation on this Mac, as its launchd file and instance.json show it. */
function installation(prefix: string, instance: Record<string, unknown>): void {
  const home = join(root, prefix, "company");
  mkdirSync(join(home, "config"), { recursive: true });
  writeFileSync(join(home, "config", "instance.json"), JSON.stringify(instance));
  mkdirSync(launchd.agents, { recursive: true });
  writeFileSync(join(launchd.agents, `${prefix}.service.plist`), toPlist({ Label: `${prefix}.service`, EnvironmentVariables: { AVS_HOME: home } }));
}

const answers: StartAnswers = { company: "Sample Bakery", founder: "Kim", template: "shop", what: "sourdough starter kits",
  who: "home bakers", language: "English", budget: 60, activity: "active", rules: ["Never promise delivery dates", "No discounts"],
  runtime: "claude", style: "Small bets, fast decisions." };
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));

describe("avs start", () => {
  it("writes the company from the answers and keeps nothing of the invented example", () => {
    const home = join(root, "company");
    const lines = startCompany(home, answers, new Date(2031, 0, 1))!;
    expect(lines.join("\n")).toContain("Sample Bakery is set up");
    expect(lines.join("\n")).toContain("tpng setup");

    const ceo = json(join(home, "config", "ceo.json"));
    expect(ceo).toMatchObject({ studio: "Sample Bakery", founder: "Kim", activity: "active", runtime: "claude", language: "English", product: "Sample Bakery" });
    // none of the founder's own connections, and a work folder of its own inside the installation
    expect(ceo.connections).toMatchObject({ all: false, apps: {}, plugins: [] });
    expect(ceo.work_folder).toBe("projects/sample-bakery");
    expect(existsSync(join(root, "projects", "sample-bakery"))).toBe(true);
    expect(ceo.test_keys).toEqual({});
    const units = ceo.units as Record<string, { active?: boolean; connections?: unknown }>;
    // the CEO starts alone and does the work itself; the prepared roles wait until it brings them in
    expect(Object.entries(units).filter(([u, v]) => !u.startsWith("_") && typeof v === "object" && v.active)).toEqual([]);
    expect(units.sales).toMatchObject({ active: false, person: "Lena" });
    expect(ceo.ceo_does_not_build).toBe(false);
    expect(lines.join("\n")).toContain("Team: the CEO alone for now");
    expect(readFileSync(join(home, "config", "HANDBOOK.md"), "utf8")).toContain("| CEO | everything for now");
    expect(Object.values(units).some((u) => typeof u === "object" && u.connections)).toBe(false);

    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain("**Sell sourdough starter kits online to home bakers.**");
    expect(goal).toContain("60 € a month");
    expect(goal).toContain("- Never promise delivery dates");
    expect(goal).toContain(`By ${strftime(new Date(2031, 0, 15), "%d.%m.%Y")}: first real buyer contact`);
    expect(ceo.deadlines).toEqual([
      { what: "first real buyer contact (`qualified_conversations` at least 1)", until: "2031-01-15", metric: "qualified_conversations" },
      { what: "first paying customer (`paying_customers` at least 1)", until: "2031-01-31", metric: "paying_customers" }]);
    expect(ceo.public_language).toBe("English");
    expect(goal).not.toContain("invoice helper");

    const instance = json(join(home, "config", "instance.json"));
    expect(instance).toMatchObject({ domain: "", service_prefix: "samplebakery.tpng", telegram_chat: "" });
    expect(instance.keychain_prefix).toBeUndefined(); // alone on this Mac: the defaults
    expect(instance.ports).toBeUndefined();
    expect(readFileSync(join(root, "founder", "FOUNDER.md"), "utf8")).toContain("How I decide: Small bets, fast decisions.");
    expect(JSON.stringify(json(join(root, "founder", "sender.json")))).not.toContain("example2");

    expect(startCompany(home, answers)).toBeNull(); // an existing company stays as it is
  });

  it.each(["founder/FOUNDER.md", "founder/sender.json", "company/state/ceo.json"])(
    "stops before setup when a partial restore left %s but no configuration",
    (file) => {
      const home = join(root, "company");
      const existing = join(root, file);
      mkdirSync(join(existing, ".."), { recursive: true });
      const content = file.endsWith(".md") ? "# My own notes\n" : '{"from":"Kim <hello@example.test>"}\n';
      writeFileSync(existing, content);
      expect(() => startCompany(home, answers)).toThrow("Existing company files");
      expect(readFileSync(existing, "utf8")).toBe(content);
      expect(existsSync(join(home, "config"))).toBe(false);
      expect(existsSync(join(root, "projects"))).toBe(false);
    },
  );

  it("asks with choices, takes the marked one on Enter and reads an own goal", async () => {
    const p = scriptedPrompter(["My Lab", "Sam", "own", "Help three local cafés sell gift cards online", "", "", "", "idea", "Deutsch", "English", "",
      "careful", "No ads", "claude"]);
    const a = await askStart(p, () => {});
    expect(a).toMatchObject({ company: "My Lab", founder: "Sam", template: "own", stage: "idea", language: "Deutsch", public_language: "English",
      budget: 100, activity: "calm", preset: "careful", rules: ["No ads"], runtime: "claude" });
    expect(goalOf(a)).toBe("Help three local cafés sell gift cards online. First show it to the people it is for and collect sign-ups before the launch.");
    expect(p.asked.some((q) => q.includes("What should the company achieve"))).toBe(true);
    const home = join(root, "lab");
    startCompany(home, a);
    expect(existsSync(join(home, "config", "units", "sales.md"))).toBe(true);
    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain("| `waitlist_signups` |"); // before the launch it counts sign-ups, not sales
    expect(goal).not.toContain("paying_customers");
    expect(goal).toContain("write to customers and the public in English");
    expect(json(join(home, "config", "ceo.json"))).toMatchObject({ language: "Deutsch", public_language: "English", activity: "calm",
      freedom: { mail: "ask", contact: "ask", post: "ask", publish: "ask", spend: "never" } });
    // "About you" in HQ speaks the founder's language
    expect(readFileSync(join(root, "founder", "FOUNDER.md"), "utf8")).toBe("# Sam\n\nFührt My Lab.\n");
  });

  it("software asks about the software; what this Mac knows is suggested, and one installed AI is not asked for", async () => {
    const p = scriptedPrompter(["My Lab", "", "saas"]);
    const lines: string[] = [];
    const a = await askStart(p, (l) => lines.push(l), { founder: "Sam", language: "Deutsch", runtimes: ["codex"] });
    expect(a).toMatchObject({ founder: "Sam", template: "saas", stage: "launched", language: "Deutsch", public_language: "Deutsch",
      budget: 100, preset: "careful", activity: "calm", rules: [], runtime: "codex" });
    expect(p.asked).toContain("What is the software, in a few words?");
    expect(p.asked.some((q) => q.includes("Which AI plan"))).toBe(false);
    expect(lines.join("\n")).toContain("AI plan: ChatGPT (Codex).");
    expect(goalOf(a)).toBe("Build and sell a product for the people who need it.");
  });

  it("every AI signs in inside the company, never with the founder's own sign-in, and the goal reads as a sentence", () => {
    const home = join(root, "company");
    const a = { ...answers, template: "saas" as const, what: "An app to plan shifts", who: "small clinics" };
    startCompany(home, a, new Date(2031, 0, 1));
    expect(json(join(home, "config", "ceo.json")).runtimes).toEqual({ codex: { home: "agent/codex", login: "subscription" },
      claude: { home: "agent/claude", login: "api" }, gemini: { home: "agent/gemini", login: "api" } });
    expect(goalOf(a)).toBe("Build and sell an app to plan shifts for small clinics.");
  });

  it("the setup in the browser makes the same company and starts nothing before the AI is signed in", async () => {
    const home = join(root, "company");
    const saved = { home: paths.home, config: paths.config, ceo: ceoFiles.config };
    Object.assign(paths, { home, config: join(home, "config") });
    ceoFiles.config = join(home, "config", "ceo.json");
    onTestFinished(() => {
      Object.assign(paths, { home: saved.home, config: saved.config });
      ceoFiles.config = saved.ceo;
    });
    expect(() => makeCompany({ company: " " })).toThrow("The company needs a name.");
    expect(() => makeCompany({ company: "Sample Bakery", jobs: ["juggling"] })).toThrow("Choose the work your employee takes over.");
    // the page can only allow what the job needs: spending stays off, whatever it sends
    makeCompany({ company: "Sample Bakery", what: "sourdough bread", jobs: ["social"], runtime: "codex", language: "Deutsch", freedom: { post: "self", spend: "self" },
      detail: { channels: ["Instagram", "Pinterest", "TikTok"], per_week: 5 } });
    expect(json(join(home, "config", "ceo.json"))).toMatchObject({ studio: "Sample Bakery", person: "Jonas", activity: "active", language: "Deutsch",
      public_language: "Deutsch", runtime: "codex", freedom: { post: "self", mail: "ask", spend: "never" }, zentrale_language: "English",
      token_cap_week: 30_000_000 }); // a new employee never works without a limit
    expect(() => chooseLanguage({ language: "Klingon" })).toThrow("This language is not available yet.");
    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain("5 posts a week on Instagram and TikTok");
    expect(goal).toContain("- What it sells: sourdough bread");
    expect(goal).not.toContain("Pinterest");
    expect(() => makeCompany({ company: "Again", jobs: ["social"] })).toThrow("There is a company here already.");
    await expect(launch(async () => undefined)).rejects.toThrow("Sign in first.");
  });

  it("the team learns where the business can be seen, its price and what was tried, in the founder's words", () => {
    const home = join(root, "company");
    startCompany(home, { ...answers, template: "saas", what: "an invoicing app", who: "freelance designers", link: "sample-invoices.example",
      price: "12 € a month", tried: "two posts, no sale yet" }, new Date(2031, 0, 1));
    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain("- Where to see it: https://sample-invoices.example");
    expect(goal).toContain("- Price: 12 € a month");
    expect(goal).toContain("- Tried so far: two posts, no sale yet");
    expect(json(join(home, "config", "ceo.json"))).toMatchObject({ product: answers.company, product_url: "https://sample-invoices.example" });
    // the handbook every unit reads names this business and this team, nothing of the invented example
    const handbook = readFileSync(join(home, "config", "HANDBOOK.md"), "utf8");
    expect(handbook).toContain(`${answers.company} of ${answers.founder}.`);
    expect(handbook).toContain("an invoicing app for freelance designers. To see: https://sample-invoices.example. Price: 12 € a month.");
    expect(handbook).toContain("## How we work together");
    expect(handbook).not.toMatch(/Example Studio|invoice helper|studio\.example|Robin/);
    // every person starts with a face from the gallery; the CEO is the penguin
    const ceo = json(join(home, "config", "ceo.json")) as { picture: string; units: Record<string, { picture?: string; active?: boolean }> };
    expect(ceo.picture).toBe("penguin");
    expect(ceo.units.sales.picture).toBe("fox");
    // a new company starts balanced: routine roles think at medium depth with a lighter model, building and checking deep
    expect(json(join(home, "config", "ceo.json"))).toMatchObject({ model_plan: "balanced", units: { sales: { reasoning: "medium" },
      product: { reasoning: "high" }, review: { reasoning: "high" } } });
  });

  it("the setup reads the product's page for what the team will find there", async () => {
    const html = '<html><head><title>Sample Invoices</title><meta property="og:site_name" content="Sample Invoices">'
      + '<meta name="description" content="Invoices that write themselves &amp; get paid."></head></html>';
    const get = (async (url: string) => ({ ok: true, status: 200, url, text: async () => html })) as unknown as typeof fetch;
    expect(await readPage("sample-invoices.example", get)).toEqual({ url: "https://sample-invoices.example", site: "Sample Invoices",
      title: "Sample Invoices", description: "Invoices that write themselves & get paid." });
    await expect(readPage("not an address", get)).rejects.toThrow("That does not look like a web address.");
    const down = (async () => ({ ok: false, status: 404 })) as unknown as typeof fetch;
    await expect(readPage("sample-invoices.example", down)).rejects.toThrow("The page answered with 404");
  });

  it("the CEO's welcome stands in prepared, in the founder's language, when the AI cannot write it, and is written once", async () => {
    const home = join(root, "company");
    startCompany(home, { ...answers, language: "Deutsch" }, new Date(2031, 0, 1));
    const saved = { config: paths.config, state: paths.state, files: { ...ceoFiles }, ready: RUNTIMES.codex.ready };
    Object.assign(paths, { config: join(home, "config"), state: join(home, "state") });
    Object.assign(ceoFiles, { config: join(home, "config", "ceo.json"), goal: join(home, "config", "GOAL.md"),
      founderArchive: join(home, "state", "founder_archive.jsonl") });
    RUNTIMES.codex.ready = () => [false, "not signed in"];
    onTestFinished(() => {
      Object.assign(paths, { config: saved.config, state: saved.state });
      Object.assign(ceoFiles, saved.files);
      RUNTIMES.codex.ready = saved.ready;
    });
    const w = await writeWelcome();
    expect(w.by).toBe("prepared");
    expect(w.greeting).toContain(`Hallo ${answers.founder}, ich bin der CEO von ${answers.company}.`);
    expect(w.greeting).toContain("hole ich Leute dazu"); // alone at first
    expect(w.intros).toEqual({});
    expect(json(join(home, "state", "welcome.json"))).toMatchObject({ by: "prepared" });
    expect(readFileSync(join(home, "state", "founder_archive.jsonl"), "utf8")).toContain(`ich bin der CEO von ${answers.company}`);
    expect((await writeWelcome()).written).toBe(w.written); // once
  });

  it.each(["never", "self", "ask"] as const)("keeps the first social deadline consistent with the posting choice %s", (post) => {
    const home = join(root, "company");
    startCompany(home, { ...answers, jobs: ["social"], budget: 0, freedom: { post } }, new Date(2031, 0, 6, 10));
    const what = post === "ask" ? "first 3 post drafts waiting for the founder's yes" : "first 3 post drafts";
    expect(json(join(home, "config", "ceo.json"))).toMatchObject({ freedom: { post }, deadlines: [{ what, until: "2031-01-07" }] });
    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain(`By ${strftime(new Date(2031, 0, 7), "%d.%m.%Y")}: ${what}.`);
    if (post !== "ask") expect(goal).not.toMatch(/only has to approve them|posts you approve|waiting for the founder's yes/i);
    if (post === "never") expect(goal).toContain("Do not publish them.");
  });

  it("an AI employee does its job itself, under its own name, and starts on the first evening", () => {
    const home = join(root, "company");
    const now = new Date(2031, 0, 6, 21, 30);
    const lines = startCompany(home, { ...answers, jobs: ["mails"], budget: 0, rules: [], detail: { tool: "Gmail", describe: "delivery times" },
      freedom: { mail: "self" } }, now);
    const ceo = json(join(home, "config", "ceo.json"));
    expect(ceo).toMatchObject({ person: "Lena", picture: "fox", ceo_does_not_build: false, freedom: { mail: "self", contact: "ask", post: "ask", spend: "never" },
      deadlines: [{ what: "reply templates for the 3 most frequent questions", until: "2031-01-07" }] });
    // nobody else works: the employee is the whole company
    expect(Object.values(ceo.units).filter((u) => typeof u === "object" && (u as { active?: boolean }).active)).toEqual([]);
    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain("Take over the customer mails of Sample Bakery");
    expect(goal).toContain("- Mailbox: Gmail");
    expect(goal).toContain("- Mostly about: delivery times");
    expect(goal).toContain("- tells Kim what only Kim can answer");
    expect(goal).toContain(`- By ${strftime(new Date(2031, 0, 7), "%d.%m.%Y")}: reply templates for the 3 most frequent questions.`);
    // the night after the start is no rest: it works until the next morning
    expect(json(join(home, "state", "ceo.json")).night_until).toMatch(/^2031-01-07T07:00:00/);
    expect(lines?.join("\n")).toContain("Your AI employee: Lena");
  });

  it("a second job is the colleague who does that work in a team", () => {
    const home = join(root, "company");
    startCompany(home, { ...answers, jobs: ["social", "offers"], budget: 0 }, new Date(2031, 0, 6, 10));
    const ceo = json(join(home, "config", "ceo.json"));
    expect(ceo.person).toBe("Jonas");
    const active = Object.entries(ceo.units).filter(([, u]) => typeof u === "object" && (u as { active?: boolean }).active);
    expect(active.map(([k]) => k)).toEqual(["finance"]);
    expect(active[0][1]).toMatchObject({ person: "Clara", title: "Quotes and invoices", fields: ["mails", "bookings"] });
    expect(readFileSync(join(home, "config", "GOAL.md"), "utf8")).toContain("Clara does the quotes and invoices for Sample Bakery; you lead them.");
    // Clara does this job, not the finance role of a team: she works on orders, looks for nobody and keeps no pipeline
    expect(active[0][1]).toMatchObject({ wake: "order", self_directed: false, pipeline: false, outside_actions: false });
    const role = readFileSync(join(home, "config", "units", "finance.md"), "utf8");
    expect(role).toContain("- prepares friendly payment reminders");
    expect(role).toContain("Jonas leads");
    const handbook = readFileSync(join(home, "config", "HANDBOOK.md"), "utf8");
    expect(handbook).toContain("| Clara (quotes and invoices) | writes quotes and follows up open invoices |");
    expect(handbook).not.toContain("switched off after");
    expect(handbook).not.toContain("not set yet");
    // started in the morning, the rest begins the morning after
    expect(json(join(home, "state", "ceo.json")).night_until).toMatch(/^2031-01-07T07:00:00/);
  });

  it("whoever has the customer mails leads, and what was said about each job stays with it", () => {
    const home = join(root, "company");
    startCompany(home, { ...answers, jobs: ["other", "mails"], detail: { describe: "Sort the photos for {founder}" }, second: { tool: "Gmail" }, budget: 0 });
    const ceo = json(join(home, "config", "ceo.json"));
    expect(ceo.person).toBe("Lena");
    expect(ceo.units.product).toMatchObject({ active: true, person: "Ben", wake: "order" });
    expect(readFileSync(join(home, "config", "GOAL.md"), "utf8")).toContain("- Mailbox: Gmail");
    const role = readFileSync(join(home, "config", "units", "product.md"), "utf8");
    expect(role).toContain("- The work: Sort the photos for {founder}");
    expect(role).toContain(`- the work as ${answers.founder} describes it`);
    expect(readFileSync(join(home, "config", "HANDBOOK.md"), "utf8")).toContain(`| Ben (something else) | ${answers.founder}'s own description of the work |`);
  });

  it("a business that already sells measures new customers", () => {
    const home = join(root, "company");
    startCompany(home, { ...answers, stage: "selling" }, new Date(2031, 0, 1));
    const goal = readFileSync(join(home, "config", "GOAL.md"), "utf8");
    expect(goal).toContain("It already sells: reach more of the right people and win new customers.");
    expect(goal).toContain("`new_customers`");
  });
});

describe("beside another installation", () => {
  it("finds the other installations on this Mac and what they use", () => {
    installation("studio.avs", { keychain_prefix: undefined, ports: undefined });
    installation("shop.avs", { keychain_prefix: "shop-", ports: { hq: 8820, hq_tailnet: 8822, project_pages: 8821, project_servers_from: 9200 } });
    const found = neighbours().sort((x, y) => x.prefix.localeCompare(y.prefix));
    expect(found.map((n) => [n.prefix, n.keychain, n.ports.hq])).toEqual([["shop.avs", "shop-", 8820], ["studio.avs", "avs-", 8790]]);
  });

  it("a new company gets free service names, keychain entries and ports, and the others stay as they are", () => {
    installation("studio.avs", {});
    installation("shop.tpng", { keychain_prefix: "shop-", ports: { hq: 8800, hq_tailnet: 8802, project_pages: 8801, project_servers_from: 9100 } });
    busy = [8900];
    const home = join(root, "company");
    const lines = startCompany(home, { ...answers, company: "Shop" }, new Date(2031, 0, 1))!;
    const instance = json(join(home, "config", "instance.json"));
    expect(instance.service_prefix).toBe("shop2.tpng");
    expect(instance.keychain_prefix).toBe("shop2-");
    // 8800-8899: the first installation's project servers; 8900 is busy; 9100-9199 the second one's
    expect(instance.ports).toEqual({ hq: 8910, project_pages: 8911, hq_tailnet: 8912, project_servers_from: 9200 });
    expect(lines.join("\n")).toContain("Beside 2 other installations on this Mac: services shop2.tpng.*, HQ on port 8910, keychain entries shop2-…");
  });

  it("the defaults stay while nobody uses them, also when only the keychain is taken", () => {
    const alone = placement("bakery", [], machine);
    expect(alone).toEqual({ service_prefix: "bakery.tpng" });
    keychain = ["avs-"];
    expect(placement("2fast", [], machine)).toEqual({ service_prefix: "c2fast.tpng", keychain_prefix: "c2fast-" });
    const other: Neighbour = { home: "/x", prefix: "a.avs", keychain: "a-", ports: { hq: 8790, hq_tailnet: 8790, project_pages: 8793, project_servers_from: 8800 } };
    expect(placement("bakery", [other], machine).ports?.hq).toBe(8900);
  });
});

describe("the language a new setup starts in", () => {
  it("is the Mac's first language, not its region or a second language", () => {
    expect(languageOf("(\n    de\n)\n", "en_US.UTF-8")).toBe("Deutsch");
    expect(languageOf('(\n    "de-DE",\n    "en-DE"\n)\n', "")).toBe("Deutsch");
    expect(languageOf('(\n    "en-DE",\n    "de-DE"\n)\n', "de_DE.UTF-8")).toBe("English");
    expect(languageOf('(\n    "pl-PL",\n    "de-PL"\n)\n', "de_DE.UTF-8")).toBeUndefined();
    expect(languageOf("", "de_DE.UTF-8")).toBe("Deutsch");
  });
});
