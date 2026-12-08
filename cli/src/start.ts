import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { addDays, localDate, strftime, supervised } from "@avs/core";
import { configFiles, founderFiles } from "@avs/shared";
import { init } from "./init.js";
import { which } from "@avs/runtimes";
import { PRESETS } from "@avs/server/agents/company/freedom";
import { planTier } from "@avs/server/agents/company/model-plan";
import { neighbours, placement, type Placement } from "./neighbours.js";
import type { Prompter } from "./prompt.js";
import { HOMES } from "./runtimes.js";

/**
 * tpng start: a new company from a few plain questions instead of edited files. It asks for the company, the founder, a
 * template or an own goal, the budget, how active the team is, the rules it must never break, the AI plan and the team,
 * then writes config/ceo.json, config/GOAL.md, config/instance.json and the founder's files itself. Everything can
 * still be changed later in HQ or in the files.
 */

/**
 * Starting points for a company: a goal to adapt, the team it needs, how many days to the first buyer and sale, and
 * the two questions that fill the goal, each with an example in its own words (shown, never taken as the answer).
 */
export const TEMPLATES = {
  shop: { label: "An online shop", goal: "Sell {what} online to {who}.", team: ["sales", "marketing", "product", "review", "finance", "ventures"],
    contact: 14, sale: 30, ask: [["What does the shop sell?", "handmade candles"], ["Who buys it?", "people who decorate their home"]], price: "from 18 € a candle" },
  newsletter: { label: "A newsletter or content brand", goal: "Grow a newsletter about {what} for {who} and earn from it.",
    team: ["marketing", "sales", "review", "finance", "research"], contact: 14, sale: 45,
    ask: [["What is it about?", "personal finance"], ["Who reads it?", "young professionals"]], price: "free, 8 € a month for the full issue" },
  saas: { label: "Software: an app, a program or an online service", goal: "Build and sell {what} for {who}.",
    team: ["product", "review", "sales", "marketing", "finance", "ventures", "research"], contact: 14, sale: 45,
    ask: [["What is the software, in a few words?", "an invoicing app"], ["Who uses it?", "freelance designers"]], price: "12 € a month per user" },
  agency: { label: "A service or agency", goal: "Win clients for {what} among {who} and deliver the work.", team: ["sales", "marketing", "product", "review", "finance"],
    contact: 7, sale: 21, ask: [["What service do you offer?", "websites"], ["For which clients?", "small restaurants"]], price: "from 1,500 € a website" },
  own: { label: "My own goal", goal: "", team: ["product", "review", "sales", "marketing", "finance", "ventures", "research"], contact: 14, sale: 30,
    price: "" },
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
  /** Where the business can be seen (a website, an app store page, a shop), its price and what was tried so far. */
  link?: string;
  price?: string;
  tried?: string;
  /** For a template: what is sold or made, and for whom. For "own": the goal itself. */
  what: string;
  who: string;
  goal?: string;
  /** Where the business stands; without it: launched, no sales yet. */
  stage?: StageName;
  /** The language the team writes to the founder in. */
  language: string;
  /** The language HQ shows itself in; without it HQ follows language. */
  zentrale_language?: string;
  /** The language of what customers and the public read; without it the same as language. */
  public_language?: string;
  budget: number;
  activity: "calm" | "active" | "full";
  rules: string[];
  runtime: "codex" | "claude" | "gemini";
  /** A ready-made freedom setting (careful, balanced, free); it also sets activity. */
  preset?: "careful" | "balanced" | "free";
  /** How the founder decides, in one or two sentences (optional). */
  style?: string;
}

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 40) || "company";

/** Languages offered as a choice; any other can be typed. */
export const LANGUAGES = ["English", "Deutsch", "Español", "Français", "Italiano", "Português", "Nederlands"];
export const CUSTOMERS_OWN = "the language each customer writes in";
/** Monthly budgets offered; any other can be typed. */
export const BUDGETS = [0, 50, 100, 250, 500];
/** The freedom presets with what they mean in one line. */
export const PRESET_CHOICES = [
  { value: "careful", label: "Careful", hint: "mails, posts and the website wait for your yes; spends nothing; works calmly" },
  { value: "balanced", label: "Balanced", hint: "mails and posts itself; first contacts, the website and spending ask you" },
  { value: "free", label: "Free", hint: "does everything itself and works as much as it can" }] as const;
/** What a new company can start with. Claude Code and Gemini CLI work only with an API key; Gemini CLI is added in tpng setup. */
export const RUNTIME_LABELS = { codex: "ChatGPT (Codex)", claude: "Claude (API key)" } as const;

const LOCALES: Record<string, string> = { en: "English", de: "Deutsch", es: "Español", fr: "Français", it: "Italiano", pt: "Português", nl: "Nederlands" };

/** What this Mac already says: the user's first name, their language and Codex and the other AI tools that are installed. */
export function guessStart(): StartGuesses {
  const full = spawnSync("id", ["-F"], { encoding: "utf8" }).stdout?.trim() ?? "";
  const locale = (process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || "").slice(0, 2).toLowerCase();
  const runtimes = (["codex", "claude"] as const).filter((n) => n === "codex" || which(n) !== n);
  const first = full.split(/\s+/)[0] ?? "";
  return { founder: first ? first[0].toUpperCase() + first.slice(1) : undefined, language: LOCALES[locale], runtimes };
}

/** What start knows about this Mac before asking: the user's first name, their language, the AI tools installed. */
export interface StartGuesses {
  founder?: string;
  language?: string;
  runtimes?: ("codex" | "claude")[];
}

/**
 * The questions, one after another. Everything that can be chosen is a choice with a sensible one marked; free text
 * is left for the name and for what the business is.
 */
export async function askStart(p: Prompter, print: (line: string) => void, guess: StartGuesses = {}): Promise<StartAnswers> {
  print("Let's set up your company. Choose with the arrow keys and Enter; a few answers you type.\n");
  const company = await p.text("What is your company called?", { example: "Northwind Studio" });
  const founder = await p.text("Your first name?", { initial: guess.founder || undefined });

  const template = await p.select("What kind of business is it?", (Object.keys(TEMPLATES) as TemplateName[])
    .map((n) => ({ value: n, label: TEMPLATES[n].label })), "saas");
  let what = "";
  let who = "";
  let goal: string | undefined;
  if (template === "own") goal = await p.text("What should the company achieve? One sentence", { example: "find the first paying customers for my idea" });
  else {
    const [[q1, e1], [q2, e2]] = TEMPLATES[template].ask;
    what = await p.text(q1, { example: e1 });
    who = await p.text(q2, { example: e2, optional: true });
  }
  const link = await p.text("Where can people see it? A website, an app store page or a shop", { optional: true });
  const price = await p.text("What does it cost?", { optional: true });
  const tried = await p.text("What have you tried so far to find customers?", { optional: true });
  const stage = await p.select("Where does it stand?", (Object.keys(STAGES) as StageName[]).map((n) => ({ value: n, label: STAGES[n].label })), "launched");

  const pickLanguage = async (question: string, first: { value: string; label: string }[], initial: string): Promise<string> => {
    const choices = [...first, ...LANGUAGES.filter((l) => !first.some((f) => f.value === l)).map((l) => ({ value: l, label: l })),
      { value: "other", label: "Another language …" }];
    const pick = await p.select(question, choices, initial);
    return pick === "other" ? p.text("Which language?") : pick;
  };
  const mine = guess.language && LANGUAGES.includes(guess.language) ? guess.language : "English";
  const language = await pickLanguage("Which language should the team write to you in?", [], mine);
  const same = `Same as with me (${language})`;
  const publicPick = await pickLanguage("And to customers and the public?",
    [{ value: language, label: same }, { value: CUSTOMERS_OWN, label: "The language each customer writes in" }], language);
  const public_language = publicPick;

  const budgetPick = await p.select("Monthly budget for tools and ads (the AI plan is extra)", [
    ...BUDGETS.map((b) => ({ value: String(b), label: `${b} €`, hint: b ? undefined : "spends nothing" })),
    { value: "other", label: "Another amount …" }], "100");
  const budget = budgetPick === "other"
    ? Math.max(0, Number((await p.text("How many euros a month?", { example: "150" })).replace(",", ".")) || 0) : Number(budgetPick);

  const preset = await p.select("How free should the team be?", PRESET_CHOICES.map((c) => ({ ...c })), "balanced");
  const activity = PRESETS[preset].activity as StartAnswers["activity"];

  const never = await p.text("Anything the team must never do?", { optional: true });
  const rules = never ? [never] : [];

  const installed = guess.runtimes?.length ? guess.runtimes : (["codex", "claude"] as const);
  const runtimeChoices = (Object.entries(RUNTIME_LABELS) as [keyof typeof RUNTIME_LABELS, string][])
    .filter(([v]) => installed.includes(v)).map(([value, label]) => ({ value, label }));
  const runtime = runtimeChoices.length === 1 ? runtimeChoices[0].value
    : await p.select("Which AI plan should the team use?", runtimeChoices, runtimeChoices[0].value);
  if (runtimeChoices.length === 1) print(`AI plan: ${runtimeChoices[0].label}.`);
  return { company, founder: founder || "Founder", template, what, who, goal, link, price, tried, stage, language, public_language, budget, activity, preset, rules, runtime };
}

/** What each role does, in one line for the team the setup shows. */
export const DOES: Record<string, string> = {
  sales: "finds people who need it and writes to them", marketing: "posts and measures what carries", product: "builds pages and small tools",
  review: "checks every piece of work before a stranger sees it", finance: "books every expense and watches the budget",
  ventures: "looks for the next small bet", research: "watches the market and the competition", requirements: "writes down what to build",
};
/** Each role's picture from the team gallery when a company starts; the CEO is the penguin. Any can be swapped later. */
export const PICTURES: Record<string, string> = { sales: "fox", marketing: "otter", product: "beaver", review: "owl", finance: "cat",
  ventures: "red-panda", research: "meerkat", requirements: "hedgehog" };

/** A link as typed ("myapp.com") as a web address. */
export const webAddress = (link: string): string => (/^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`);

/** The business in the founder's own words, for GOAL.md; empty when nothing beyond the goal was said. */
function businessOf(a: StartAnswers): string {
  const lines = [["What it is", a.what], ["For", a.who], ["Where to see it", a.link ? webAddress(a.link) : ""], ["Price", a.price],
    ["Tried so far", a.tried]].filter(([, v]) => v?.trim()).map(([k, v]) => `- ${k}: ${v?.trim()}`);
  return lines.length ? `\n## The business, in ${a.founder}'s words\n\n${lines.join("\n")}\n` : "";
}

/**
 * The company's handbook to start with: what it is and sells in the founder's words, and who does what in this team.
 * How the team works together comes from the example, with the founder's name; nothing of the example's product stays.
 */
function handbookOf(a: StartAnswers, units: Record<string, Record<string, unknown>>, example: string): string {
  const together = example.includes("## How we work together") ? example.slice(example.indexOf("## How we work together")) : "";
  const exampleFounder = /^Example Studio of (\w+)\./m.exec(example)?.[1];
  const what = a.what.trim().replace(/[.!?]+$/, "");
  const sells = [what && `${what}${a.who ? ` for ${a.who.trim().replace(/[.!?]+$/, "")}` : ""}.`, a.link && `To see: ${webAddress(a.link)}.`,
    a.price ? `Price: ${a.price}.` : "Price: not set yet."].filter(Boolean).join(" ");
  const rows = Object.entries(units).filter(([u, v]) => !u.startsWith("_") && typeof v === "object" && v.active)
    .map(([u, v]) => `| ${String(v.person ?? u)} (${String(v.title ?? u).toLowerCase()}) | ${DOES[u] ?? ""} |`).join("\n");
  return `# Company handbook

Everyone reads this at the start of every order. It keeps units from promising different things. The CEO keeps it current; what is not in here is not promised.

## What we are

${a.company} of ${a.founder}. The CEO and the units work on their own, ${a.founder} sets goal and means. ${goalOf(a)}

## What we sell

${sells || "Not written down yet."} The CEO keeps scope, price and limits current here.

## What the product can do today

Not written down yet. Whoever checks the product first writes here what it can do today, with evidence.

## What we must not promise

Anything that is not in this handbook: results, dates, customer successes, prices that are not set.

## Who does what

| Unit | Responsible for |
| --- | --- |
| CEO | priorities, decisions, talking to ${a.founder}, handing out mails |
${rows}

${exampleFounder ? together.replaceAll(exampleFounder, a.founder) : together}`.trimEnd() + "\n";
}

/** The goal sentence from the answers. */
export function goalOf(a: StartAnswers): string {
  const next = STAGES[a.stage ?? "launched"].next;
  if (a.template === "own") return (a.goal || "Find the first paying customers.").replace(/\.?$/, ".") + next;
  const inside = (s: string) => s.trim().replace(/[.!?]+$/, "").replace(/^(A|An|The|My|Our|Some)\b/, (w) => w.toLowerCase());
  return TEMPLATES[a.template].goal.replace("{what}", inside(a.what) || "a product").replace("{who}", inside(a.who) || "the people who need it") + next;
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
  // HQ moves a deadline in ceo.json and in this sentence, which it finds by "By DD.MM.YYYY:"
  const deadlines = deadlinesOf(a, start).map((d) => `- By ${strftime(new Date(`${d.until}T12:00:00`), "%d.%m.%Y")}: ${d.what}.`).join("\n");
  const rules = a.rules.map((r) => `- ${r}`).join("\n");
  return `# Goal of the CEO

Set by the founder. Only the founder changes this file.

**${goalOf(a)}**
${businessOf(a)}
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
    if (PICTURES[unit] && !v.picture) v.picture = PICTURES[unit];
    // routine work thinks at medium depth; building and checking keep the deep reasoning
    v.reasoning = planTier("balanced", unit) ? "medium" : "high";
    delete v.connections;
    if (typeof v.work_folder === "string") v.work_folder = work;
  }
  Object.assign(ceo, {
    studio: a.company, founder: a.founder, product: a.company, picture: "penguin", model_plan: "balanced", ...(a.link ? { product_url: webAddress(a.link) } : {}), language: a.language, public_language: a.public_language || a.language,
    activity: a.activity, runtime: a.runtime, ...(a.preset ? { freedom: { ...PRESETS[a.preset].freedom } } : {}),
    ...(a.zentrale_language ? { zentrale_language: a.zentrale_language } : {}),
    // each runtime signs in inside the company (tpng setup); without a home Codex would use the founder's own ~/.codex
    runtimes: Object.fromEntries(Object.entries(HOMES).map(([n, home]) => [n, { home, login: n === "codex" ? "subscription" : "api" }])),
    work_folder: work, more_folders: [], test_keys: {},
    // none of the founder's own accounts until they connect one: all=true would hand over every connection of their Codex
    connections: { _note: "all=true: the same connections as in the founder's own Codex or Claude Code.", all: false, apps: {}, mcp: [], plugins: [] },
    deadlines: deadlinesOf(a, now),
  });
  if (!a.link) delete ceo.product_url;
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
  writeFileSync(join(config, "HANDBOOK.md"), handbookOf(a, units, readFileSync(join(config, "HANDBOOK.md"), "utf8")));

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
      + `services ${at.service_prefix}.*${at.ports ? `, HQ on port ${at.ports.hq}` : ""}${at.keychain_prefix ? `, keychain entries ${at.keychain_prefix}…` : ""}`] : []), "",
    "Next:",
    "  1. tpng setup                   sign in your AI plan",
    "  2. tpng check                   see what is still missing (mail, Telegram, website are optional)",
    supervised()
      ? "  3. tpng serve starts the company by itself as soon as an AI is signed in; tpng hq to see it"
      : "  3. tpng services --install      start the company; then tpng to talk to your CEO, tpng hq to see it"];
}
