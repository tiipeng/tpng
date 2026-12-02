import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { addDays, localDate, strftime } from "@avs/core";
import { configFiles, founderFiles } from "@avs/shared";
import { init } from "./init.js";
import { neighbours, placement, type Placement } from "./neighbours.js";

/**
 * tpng start: a new company from a few plain questions instead of edited files. It asks for the company, the founder, a
 * template or an own goal, the budget, how active the team is, the rules it must never break, the AI plan and the team,
 * then writes config/ceo.json, config/GOAL.md, config/instance.json and the founder's files itself. Everything can
 * still be changed later in the Zentrale or in the files.
 */

/**
 * Starting points for a company: a goal to adapt, the team it needs, how many days to the first buyer and sale, and
 * the two questions that fill the goal, each with an example in its own words (shown, never taken as the answer).
 */
export const TEMPLATES = {
  shop: { label: "An online shop", goal: "Sell {what} online to {who}.", team: ["sales", "marketing", "product", "review", "finance", "ventures"],
    contact: 14, sale: 30, ask: ["What does the shop sell? (for example: handmade candles)", "Who buys it? (for example: people who decorate their home)"] },
  newsletter: { label: "A newsletter or content brand", goal: "Grow a newsletter about {what} for {who} and earn from it.",
    team: ["marketing", "sales", "review", "finance", "research"], contact: 14, sale: 45,
    ask: ["What is it about? (for example: personal finance)", "Who reads it? (for example: young professionals)"] },
  saas: { label: "Software: an app, a program or an online service", goal: "Build and sell {what} for {who}.",
    team: ["product", "review", "sales", "marketing", "finance", "ventures", "research"], contact: 14, sale: 45,
    ask: ["What is the software, in a few words? (for example: an invoicing app)", "Who uses it? (for example: freelance designers)"] },
  agency: { label: "A service or agency", goal: "Win clients for {what} among {who} and deliver the work.", team: ["sales", "marketing", "product", "review", "finance"],
    contact: 7, sale: 21, ask: ["What service do you offer? (for example: websites)", "For which clients? (for example: small restaurants)"] },
  own: { label: "My own goal", goal: "", team: ["product", "review", "sales", "marketing", "finance", "ventures", "research"], contact: 14, sale: 30 },
} as const;
export type TemplateName = keyof typeof TEMPLATES;

/**
 * Where the business stands decides what its first weeks measure: before the launch people who sign up, after it the
 * first paying customers, and for one that already sells new customers won by the company.
 */
export const STAGES = {
  idea: {
    label: "Not launched yet", next: " First show it to the people it is for and collect sign-ups before the launch.",
    metrics: [["waitlist_signups", "people who signed up to hear about the launch (confirmed address)"],
      ["qualified_conversations", "conversations with a fitting customer in which the need was discussed"]],
    deadlines: [[7, "a page live where people can sign up", "waitlist_signups"], [21, "first 10 sign-ups (`waitlist_signups` at least 10)", "waitlist_signups"]],
  },
  launched: {
    label: "Launched, no sales yet", next: "",
    metrics: [["qualified_conversations", "conversations with a fitting customer in which the need was discussed"],
      ["paying_customers", "customers who paid"], ["revenue_eur", "paid revenue in euros"]],
    deadlines: [["contact", "first real buyer contact (`qualified_conversations` at least 1)", "qualified_conversations"],
      ["sale", "first paying customer (`paying_customers` at least 1)", "paying_customers"]],
  },
  selling: {
    label: "Already selling", next: " It already sells: reach more of the right people and win new customers.",
    metrics: [["qualified_conversations", "conversations with a fitting customer that the company started"],
      ["new_customers", "customers who paid for the first time after the company's own work"], ["revenue_eur", "paid revenue in euros"]],
    deadlines: [[7, "first conversation the company started (`qualified_conversations` at least 1)", "qualified_conversations"],
      [30, "first new customer won by the company (`new_customers` at least 1)", "new_customers"]],
  },
} as const;
export type StageName = keyof typeof STAGES;

export interface StartAnswers {
  company: string;
  founder: string;
  template: TemplateName;
  /** For a template: what is sold or made, and for whom. For "own": the goal itself. */
  what: string;
  who: string;
  goal?: string;
  /** Where the business stands; without it: launched, no sales yet. */
  stage?: StageName;
  /** The language the team writes to the founder in. */
  language: string;
  /** The language of what customers and the public read; without it the same as language. */
  public_language?: string;
  budget: number;
  activity: "calm" | "active" | "full";
  rules: string[];
  runtime: "codex" | "claude" | "gemini";
  /** How the founder decides, in one or two sentences (optional). */
  style?: string;
}

/** Asks one question with a default; returns the answer or the default. */
export type Ask = (question: string, fallback?: string) => Promise<string>;

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 40) || "company";

/** The questions, one after another; empty answers take the default shown. */
export async function askStart(ask: Ask, print: (line: string) => void): Promise<StartAnswers> {
  print("Let's set up your company. Press Enter to take the suggestion in brackets.\n");
  const company = (await ask("What is your company called?", "My Studio")).trim();
  const founder = (await ask("And your first name?", "Founder")).trim();
  print("\nWhat kind of business is it?");
  const names = Object.keys(TEMPLATES) as TemplateName[];
  names.forEach((n, i) => print(`  ${i + 1}. ${TEMPLATES[n].label}`));
  const pick = (await ask("Choose a number", "1")).trim();
  const template = names[Math.max(0, Math.min(names.length - 1, (Number(pick) || 1) - 1))];
  let what = "";
  let who = "";
  let goal: string | undefined;
  if (template === "own") goal = (await ask("What should the company achieve? One sentence", "Find the first paying customers for my idea")).trim();
  else {
    what = (await ask(TEMPLATES[template].ask[0])).trim();
    who = (await ask(TEMPLATES[template].ask[1])).trim();
  }
  print("\nWhere does it stand?");
  const stages = Object.keys(STAGES) as StageName[];
  stages.forEach((n, i) => print(`  ${i + 1}. ${STAGES[n].label}`));
  const where = (await ask("Choose a number", "2")).trim();
  const stage = stages[Math.max(0, Math.min(stages.length - 1, (Number(where) || 2) - 1))];
  const language = (await ask("Which language should the team write to you in?", "English")).trim();
  const public_language = (await ask("And to customers and the public?", language)).trim();
  const budget = Math.max(0, Number((await ask("Monthly budget in euros for tools and ads", "100")).replace(",", ".")) || 0);
  const level = (await ask("How active should the team be: calm, active or full?", "active")).trim().toLowerCase();
  const activity = (["calm", "active", "full"].includes(level) ? level : "active") as StartAnswers["activity"];
  print("\nRules it must never break, one per line. An empty line ends the list.");
  const rules: string[] = [];
  for (;;) {
    const r = (await ask(`Rule ${rules.length + 1}`, "")).trim();
    if (!r) break;
    rules.push(r);
  }
  const plan = (await ask("Which AI plan do you use: chatgpt (Codex), claude (Claude Code) or gemini (Gemini CLI)?", "chatgpt"))
    .trim().toLowerCase();
  const runtime = plan.includes("claude") ? "claude" : plan.includes("gemini") ? "gemini" : "codex";
  const style = (await ask("How do you decide, in one sentence? (optional)", "")).trim();
  return { company, founder, template, what, who, goal, stage, language, public_language, budget, activity, rules, runtime, style: style || undefined };
}

/** The goal sentence from the answers. */
export function goalOf(a: StartAnswers): string {
  const next = STAGES[a.stage ?? "launched"].next;
  if (a.template === "own") return (a.goal || "Find the first paying customers.").replace(/\.?$/, ".") + next;
  return TEMPLATES[a.template].goal.replace("{what}", a.what || "a product").replace("{who}", a.who || "the people who need it") + next;
}

/** The deadlines of the first weeks: [what, until (YYYY-MM-DD), metric]. */
export function deadlinesOf(a: StartAnswers, start: Date): { what: string; until: string; metric: string }[] {
  const t = TEMPLATES[a.template];
  return STAGES[a.stage ?? "launched"].deadlines.map(([days, what, metric]) => ({ what,
    until: localDate(addDays(start, days === "contact" ? t.contact : days === "sale" ? t.sale : days)), metric }));
}

function goalFile(a: StartAnswers, start: Date): string {
  const stage = STAGES[a.stage ?? "launched"];
  const metrics = stage.metrics.map(([m, meaning]) => `| \`${m}\` | ${meaning} |`).join("\n");
  // the Zentrale moves a deadline in ceo.json and in this sentence, which it finds by "By DD.MM.YYYY:"
  const deadlines = deadlinesOf(a, start).map((d) => `- By ${strftime(new Date(`${d.until}T12:00:00`), "%d.%m.%Y")}: ${d.what}.`).join("\n");
  const rules = a.rules.map((r) => `- ${r}`).join("\n");
  return `# Goal of the CEO

Set by the founder. Only the founder changes this file.

**${goalOf(a)}**

If you conclude that an idea does not hold, stop it and tell the founder briefly why. Every experiment is a small bet: at the start you set when it ends and how you measure success, and at the end you decide to go on or stop.

## Metrics

Progress shows only in these numbers, not in finished tasks:

| Metric | Meaning |
| --- | --- |
${metrics}

A metric rises only with evidence (for example a customer's reply, a confirmed sign-up, an incoming payment). Preparatory work such as lists and drafts does not count.

## Deadlines

${deadlines}

If a deadline is missed, you decide yourself on a change of course or stopping and tell the founder.

## Limits

Everything that is not here you decide yourself.

- Asking the founder: only for money beyond the budget or when a human really has to act, for example a sign-in with the founder's credentials, a CAPTCHA or a signature.
- Money: ${a.budget} € a month are yours to spend, for example on tools or ad tests. Every expense is in the journal with amount and purpose. What goes beyond the budget you ask the founder about.
- Law: follow applicable law, for example no unlawful advertising mail and data protection.
- Language: write to customers and the public in ${a.public_language || a.language}, unless a customer writes in another language.
${rules ? `\nRules the founder set, never to be broken:\n\n${rules}\n` : ""}`;
}

/**
 * Creates the company in home from the answers; returns the lines to show, or null if a company is already there.
 * The example's invented accounts, connectors and keys are cleared, so nothing of the example company leaks in.
 */
export function startCompany(home: string, a: StartAnswers, now: Date = new Date(), place?: Placement): string[] | null {
  const created = init(home);
  if (!created) return null;
  const config = join(home, "config");
  const root = resolve(home, "..");
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
  const write = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, 1) + "\n");
  const name = slug(a.company);
  // the company's work folder lies inside the installation, never on a folder of the founder with the same name
  const work = `projects/${name}`;
  mkdirSync(join(root, work), { recursive: true });

  const ceo = read(join(config, "ceo.json"));
  const team = new Set<string>(TEMPLATES[a.template].team);
  const units = (ceo.units ?? {}) as Record<string, Record<string, unknown>>;
  for (const [unit, v] of Object.entries(units)) {
    if (unit.startsWith("_") || typeof v !== "object") continue;
    v.active = team.has(unit);
    delete v.connections;
    if (typeof v.work_folder === "string") v.work_folder = work;
  }
  Object.assign(ceo, {
    studio: a.company, founder: a.founder, product: "", language: a.language, public_language: a.public_language || a.language,
    activity: a.activity, runtime: a.runtime,
    work_folder: work, more_folders: [], test_keys: {},
    // none of the founder's own accounts until they connect one: all=true would hand over every connection of their Codex
    connections: { _note: "all=true: the same connections as in the founder's own Codex or Claude Code.", all: false, apps: {}, mcp: [], plugins: [] },
    deadlines: deadlinesOf(a, now),
  });
  delete ceo.product_url;
  write(join(config, "ceo.json"), ceo);

  // beside another installation on this Mac it gets its own service names, keychain entries and ports
  const others = neighbours();
  const at = place ?? placement(name, others);
  const instance = read(join(config, "instance.json"));
  delete instance.keychain_prefix;
  delete instance.ports;
  Object.assign(instance, { domain: "", github_account: "", backup_repos: [], service_prefix: at.service_prefix,
    telegram_chat: "", hq_url: "", postiz_accounts: {}, ...(at.keychain_prefix ? { keychain_prefix: at.keychain_prefix } : {}),
    ...(at.ports ? { ports: at.ports } : {}) });
  write(join(config, "instance.json"), instance);

  writeFileSync(join(config, "GOAL.md"), goalFile(a, now));

  const founder = join(root, "founder");
  writeFileSync(join(founder, "FOUNDER.md"), `# ${a.founder}\n\nThe founder of ${a.company}.${a.style ? `\n\nHow I decide: ${a.style}` : ""}\n`);
  const sender = join(founder, "sender.json");
  if (existsSync(sender)) write(sender, { from: `${a.company} <hello@example.invalid>`, receiving_checked: false, allowed_domains: [] });

  for (const [file, schema] of Object.entries(configFiles)) {
    const f = join(config, file);
    if (existsSync(f)) schema.parse(JSON.parse(readFileSync(f, "utf8")));
  }
  if (existsSync(sender)) founderFiles["sender.json"].parse(JSON.parse(readFileSync(sender, "utf8")));

  const on = Object.entries(units).filter(([u, v]) => !u.startsWith("_") && typeof v === "object" && v.active)
    .map(([u, v]) => `${String(v.person ?? u)} (${String(v.title ?? u)})`).join(", ");
  return [`${a.company} is set up in ${home}.`, "",
    `Goal: ${goalOf(a)}`,
    `Team: the CEO with ${on}`,
    `Budget: ${a.budget} € a month · activity: ${a.activity} · AI: ${{ claude: "Claude Code", gemini: "Gemini CLI", codex: "Codex (ChatGPT)" }[a.runtime]}`,
    ...(at.ports || at.keychain_prefix ? [`Beside ${others.length === 1 ? "another installation" : `${others.length} other installations`} on this Mac: `
      + `services ${at.service_prefix}.*${at.ports ? `, Zentrale on port ${at.ports.hq}` : ""}${at.keychain_prefix ? `, keychain entries ${at.keychain_prefix}…` : ""}`] : []), "",
    "Next:",
    "  1. tpng setup                   sign in your AI plan",
    "  2. tpng check                   see what is still missing (mail, Telegram, website are optional)",
    "  3. tpng services --install      start the company; then tpng to talk to your CEO"];
}
