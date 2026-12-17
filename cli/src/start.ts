import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { addDays, isoLocal, localDate, strftime, supervised } from "@avs/core";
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
 * Starting points for a company: a goal to adapt, how many days to the first buyer and sale, and
 * the two questions that fill the goal, each with an example in its own words (shown, never taken as the answer).
 */
export const TEMPLATES = {
  shop: { label: "An online shop", goal: "Sell {what} online to {who}.",
    contact: 14, sale: 30, ask: [["What does the shop sell?", "handmade candles"], ["Who buys it?", "people who decorate their home"]], price: "from 18 € a candle" },
  newsletter: { label: "A newsletter or content brand", goal: "Grow a newsletter about {what} for {who} and earn from it.",
    contact: 14, sale: 45,
    ask: [["What is it about?", "personal finance"], ["Who reads it?", "young professionals"]], price: "free, 8 € a month for the full issue" },
  saas: { label: "Software: an app, a program or an online service", goal: "Build and sell {what} for {who}.",
    contact: 14, sale: 45,
    ask: [["What is the software, in a few words?", "an invoicing app"], ["Who uses it?", "freelance designers"]], price: "12 € a month per user" },
  agency: { label: "A service or agency", goal: "Win clients for {what} among {who} and deliver the work.",
    contact: 7, sale: 21, ask: [["What service do you offer?", "websites"], ["For which clients?", "small restaurants"]], price: "from 1,500 € a website" },
  own: { label: "My own goal", goal: "", contact: 14, sale: 30,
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

/**
 * The jobs an AI employee takes over, for a company that is one or two employees instead of a team. Each has the name
 * and picture of the role that does this work in a team, the actions outside it may only take as the founder sets them,
 * what counts and the first result. With two jobs the first employee leads and the second is that role's unit; whoever
 * has the customer mails leads, because every mail wakes the lead and would otherwise cost a second block to pass on.
 */
export const JOBS = {
  social: { label: "Social media", text: "plans and writes posts for your channels", person: "Jonas", unit: "marketing",
    picture: "otter", fields: ["posts"], duties: ["{n} posts a week on {channels}", "picture ideas and texts that fit your business",
      "reads comments and suggests replies"], freedom: { post: "Publishing posts" },
    counts: "finished post drafts and the time you save", first: "first 3 post drafts waiting for the founder's yes" },
  mails: { label: "Customer mails", text: "answers enquiries and keeps reply templates", person: "Lena", unit: "sales", picture: "fox",
    fields: ["mails"], duties: ["reads new customer mails and prepares replies", "keeps templates for the most frequent questions",
      "tells you what only you can answer"], freedom: { mail: "Sending replies" },
    counts: "mails answered, and how fast", first: "reply templates for the 3 most frequent questions" },
  offers: { label: "Quotes and invoices", text: "writes quotes and follows up open invoices", person: "Clara", unit: "finance", picture: "cat",
    fields: ["mails", "bookings"], duties: ["writes quotes from your notes", "keeps an eye on open invoices", "prepares friendly payment reminders"],
    freedom: { mail: "Sending quotes and payment reminders" }, counts: "quotes a week and open amounts", first: "the first quote as a draft" },
  other: { label: "Something else", text: "you describe the work yourself", person: "Ben", unit: "product", picture: "beaver",
    fields: ["mails"], duties: ["the work as you describe it", "asks back when something is unclear"],
    freedom: { mail: "Sending mails", post: "Posting on your accounts", publish: "Putting a website live" },
    counts: "the result you set", first: "a first draft to look at" },
} as const;
export type JobName = keyof typeof JOBS;
export const leadFirst = (jobs: JobName[]): JobName[] => [...jobs.filter((j) => j === "mails"), ...jobs.filter((j) => j !== "mails")].slice(0, 2);
/** Channels the social media employee can post on, and how often a week. */
export const CHANNELS = ["Instagram", "Facebook", "TikTok", "LinkedIn", "Threads"];
export const PER_WEEK = [2, 3, 5];
/** How much the AI may work a week, in million tokens (token_cap_week); a block takes about half a million. */
export const AI_WEEK = [{ value: "10", label: "A little", hint: "about 20 work sessions a week" },
  { value: "30", label: "Normal", hint: "about 60 work sessions a week" }, { value: "100", label: "A lot", hint: "about 200 work sessions a week" }];

/** What the founder said about the first job, in their words. */
export interface JobDetail {
  channels?: string[];
  per_week?: number;
  /** The mailbox for customer mails, or the program quotes are written in today. */
  tool?: string;
  /** The work in the founder's words, or what the mails are mostly about. */
  describe?: string;
}

export interface StartAnswers {
  company: string;
  founder: string;
  template: TemplateName;
  /** One or two jobs: the company is then AI employees for them instead of a team led by a CEO. */
  jobs?: JobName[];
  detail?: JobDetail;
  /** The same about the second job. */
  second?: JobDetail;
  /** The founder's freedom setting per action, from the setup (what is not set asks first). */
  freedom?: Partial<Record<"mail" | "contact" | "post" | "publish" | "spend", "self" | "ask" | "never">>;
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
  /** The most the AI may use a week, in million tokens; without it there is no cap. */
  ai_week?: number;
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

/** The two lines of FOUNDER.md per language: who the founder is to the company, and the start of how they decide. */
const ABOUT_FOUNDER: Record<string, [string, string]> = {
  English: ["The founder of {company}.", "How I decide:"], Deutsch: ["Führt {company}.", "So entscheide ich:"],
  Español: ["Dirige {company}.", "Así decido:"], Français: ["Dirige {company}.", "Comment je décide :"],
  Italiano: ["Guida {company}.", "Come decido:"], Português: ["Dirige {company}.", "Como decido:"], Nederlands: ["Leidt {company}.", "Zo beslis ik:"],
};
const LOCALES: Record<string, string> = { en: "English", de: "Deutsch", es: "Español", fr: "Français", it: "Italiano", pt: "Português", nl: "Nederlands" };

/** The language a Mac is set to ("defaults read -g AppleLanguages", its first one); the terminal's LANG can name only the region. */
export const languageOf = (appleLanguages: string, lang: string): string | undefined =>
  LOCALES[(/[a-z]{2}(?=[-_"\s,)])/.exec(appleLanguages)?.[0] ?? lang.slice(0, 2)).toLowerCase()];

/** What this Mac already says: the user's first name, their language and Codex and the other AI tools that are installed. */
export function guessStart(): StartGuesses {
  const full = spawnSync("id", ["-F"], { encoding: "utf8" }).stdout?.trim() ?? "";
  const apple = process.platform === "darwin" ? spawnSync("defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8" }).stdout ?? "" : "";
  const language = languageOf(apple, process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || "");
  const runtimes = (["codex", "claude"] as const).filter((n) => n === "codex" || which(n) !== n);
  const first = full.split(/\s+/)[0] ?? "";
  return { founder: first ? first[0].toUpperCase() + first.slice(1) : undefined, language, runtimes };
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

  const preset = await p.select("How free should the team be?", PRESET_CHOICES.map((c) => ({ ...c })), "careful");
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
/** The same for a company of AI employees, whose second one does a job and not the role the unit has in a team. */
export const doesOf = (unit: string, title?: string, founder = "the founder"): string => {
  const job = Object.values(JOBS).find((j) => j.unit === unit && j.label === title);
  return job ? about(job.text, founder) : DOES[unit] ?? "";
};
/** What is written to the founder ("your business"), said about them. */
const about = (text: string, founder: string) => text.replace(/\byour\b/g, `${founder}'s`).replace(/\byou describe\b/g, `${founder} describes`)
  .replace(/\byou\b/g, founder).replace(" describes the work yourself", "'s own description of the work");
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
  const whole = example.includes("## How we work together") ? example.slice(example.indexOf("## How we work together")) : "";
  // an employee the founder hired for a job stays, also in a week without enquiries
  const together = a.jobs?.length ? whole.replace(/^- A unit without an evidenced result.*\n?/m, "") : whole;
  const exampleFounder = /^Example Studio of (\w+)\./m.exec(example)?.[1];
  const what = a.what.trim().replace(/[.!?]+$/, "");
  const sells = [what && `${what}${a.who ? ` for ${a.who.trim().replace(/[.!?]+$/, "")}` : ""}.`, a.link && `To see: ${webAddress(a.link)}.`,
    a.price ? `Price: ${a.price}.` : a.jobs?.length ? `Prices: only those ${a.founder} gave.` : "Price: not set yet."].filter(Boolean).join(" ");
  const rows = Object.entries(units).filter(([u, v]) => !u.startsWith("_") && typeof v === "object" && v.active)
    .map(([u, v]) => `| ${String(v.person ?? u)} (${String(v.title ?? u).toLowerCase()}) | ${doesOf(u, String(v.title ?? ""), a.founder)} |`).join("\n");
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
${rows ? `| CEO | priorities, decisions, talking to ${a.founder}, handing out mails |\n${rows}`
    : `| CEO | everything for now: the work, decisions, talking to ${a.founder}; brings in the prepared roles when the work needs them |`}

${exampleFounder ? together.replaceAll(exampleFounder, a.founder) : together}`.trimEnd() + "\n";
}

/** The answers with the leading job first; what was said about each job moves with it. */
export function leadOrder(a: StartAnswers): StartAnswers {
  if (!a.jobs?.length) return a;
  const jobs = leadFirst(a.jobs);
  return jobs[0] === a.jobs[0] ? { ...a, jobs } : { ...a, jobs, detail: a.second, second: a.detail };
}

/** The goal sentence from the answers. */
export function goalOf(a: StartAnswers): string {
  if (a.jobs?.length) return jobGoal(a);
  const next = STAGES[a.stage ?? "launched"].next;
  if (a.template === "own") return (a.goal || "Find the first paying customers.").replace(/\.?$/, ".") + next;
  const inside = (s: string) => s.trim().replace(/[.!?]+$/, "").replace(/^(A|An|The|My|Our|Some)\b/, (w) => w.toLowerCase());
  return TEMPLATES[a.template].goal.replace("{what}", inside(a.what) || "a product").replace("{who}", inside(a.who) || "the people who need it") + next;
}

const listed = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0] ?? "");
const channelsOf = (d: JobDetail = {}) => listed(d.channels?.length ? d.channels : ["Instagram"]);

/** The goal of an AI employee: the first job, in the founder's words where they gave them; a second job is its colleague's. */
function jobGoal(a: StartAnswers): string {
  const [first, second] = a.jobs ?? [];
  const d = a.detail ?? {};
  const work = {
    social: `Take over the social media of ${a.company}: prepare ${d.per_week ?? 3} posts a week on ${channelsOf(d)}.`
      + (a.freedom?.post === "never" ? " Do not publish them." : a.freedom?.post === "self" ? "" : ` Wait for ${a.founder} to approve them before publication.`),
    mails: `Take over the customer mails of ${a.company}: read them, prepare replies and keep reply templates, so that ${a.founder} only answers what only they can.`,
    offers: `Take over the quotes and invoices of ${a.company}: write quotes from ${a.founder}'s notes and follow up open invoices.`,
    other: `Take over this work for ${a.company}: ${(d.describe ?? "").trim().replace(/[.!?]?$/, ".") || "what " + a.founder + " describes."}`,
  }[first];
  return second ? `${work} ${JOBS[second].person} does the ${JOBS[second].label.toLowerCase()} for ${a.company}; you lead them.` : work;
}

/** The deadlines of the first weeks: [what, until (YYYY-MM-DD), metric]. */
export function deadlinesOf(a: StartAnswers, start: Date): { what: string; until: string; metric?: string }[] {
  // an employee's first result comes the next day; it needs no metric, the founder sees it
  if (a.jobs?.length) {
    const first = a.jobs[0];
    const what = first === "social" && (a.freedom?.post ?? "ask") !== "ask" ? "first 3 post drafts" : JOBS[first].first;
    return [{ what, until: localDate(addDays(start, 1)) }];
  }
  const t = TEMPLATES[a.template];
  return STAGES[a.stage ?? "launched"].deadlines.map(([days, what, metric]) => ({ what,
    until: localDate(addDays(start, days === "contact" ? t.contact : days === "sale" ? t.sale : days)), metric }));
}

/** What the founder said about a job, as lines. */
function jobWords(job: JobName, d: JobDetail): string[] {
  return [["Channels", job === "social" ? channelsOf(d) : ""], ["Posts a week", job === "social" ? String(d.per_week ?? 3) : ""],
    [job === "mails" ? "Mailbox" : "Written today with", d.tool ?? ""], [job === "other" ? "The work" : "Mostly about", d.describe ?? ""]]
    .filter(([, v]) => v.trim()).map(([k, v]) => `- ${k}: ${v.trim()}`);
}

/** A job's duties; they are written to the founder, the employee reads them about the founder. */
const dutiesOf = (job: JobName, d: JobDetail, founder: string): string[] => JOBS[job].duties.map((x) =>
  `- ${about(x.replace("{n}", String(d.per_week ?? 3)).replace("{channels}", channelsOf(d)), founder)}`);

/** The role of the second AI employee: its job, not the one the unit has in a team. */
function secondRole(a: StartAnswers, job: JobName, lead: string): string {
  const d = a.second ?? {};
  const words = jobWords(job, d);
  return `# ${JOBS[job].label}

## Mission
Take over the ${JOBS[job].label === "Something else" ? "work described here" : JOBS[job].label.toLowerCase()} of ${a.company}, so that ${a.founder} only has to look at it and approve it.

## How you work
${dutiesOf(job, d, a.founder).join("\n")}
- ${lead} leads: what ${a.founder} or a customer asks for reaches you through ${lead}. What only ${a.founder} can answer, you ask ${lead}.
- What reaches other people goes out only as ${a.founder}'s freedom setting says; a draft ${a.founder} can approve is a finished result.
- A mail with a file attached is sent by ${lead}: save the file in your folder and tell ${lead} its full path.
- You do not look for new customers and do not invent prices, dates or facts about the business.
${words.length ? `\n## In ${a.founder}'s words\n${words.join("\n")}\n` : ""}
## Measured by
${JOBS[job].counts[0].toUpperCase() + JOBS[job].counts.slice(1).replace("you approve", `${a.founder} approves`).replace("you save", `${a.founder} saves`).replace("you set", `${a.founder} sets`)}.
`;
}

/** GOAL.md of an AI employee: the job, what the founder said about it, what counts, the first result and the limits. */
function jobGoalFile(a: StartAnswers, start: Date): string {
  const [first] = a.jobs!;
  const job = JOBS[first];
  const d = a.detail ?? {};
  const words = [...[["Business", a.company], ["What it sells", a.what], ["Where to see it", a.link ? webAddress(a.link) : ""]]
    .filter(([, v]) => v.trim()).map(([k, v]) => `- ${k}: ${v.trim()}`), ...jobWords(first, d)];
  const duties = dutiesOf(first, d, a.founder);
  const deadlines = deadlinesOf(a, start).map((x) => `- By ${strftime(new Date(`${x.until}T12:00:00`), "%d.%m.%Y")}: ${x.what}.`).join("\n");
  const rules = a.rules.map((r) => `- ${r}`).join("\n");
  return `# Goal

Set by the founder. Only the founder changes this file.

**${goalOf(a)}**

## The work, in ${a.founder}'s words

${words.join("\n")}

## What you do

${duties.join("\n")}

You start right away: the first result is due the next day, and on the first evening you work on it instead of resting.

## What counts

${job.counts[0].toUpperCase() + job.counts.slice(1)}. Drafts ${a.founder} can approve and work that is done count, plans do not.

## Deadlines

${deadlines}

## Limits

Everything that is not here you decide yourself.

- What reaches other people (mails, posts, a website) goes out only as ${a.founder}'s freedom setting says; whatever waits for their yes they see in HQ.
- Asking the founder: only for money beyond the budget or when a human really has to act, for example connecting an account with their sign-in.
- Money: ${a.budget} € a month are yours to spend. Every expense is in the journal with amount and purpose. What goes beyond the budget you ask the founder about.
- Law: follow applicable law, for example no unlawful advertising mail and data protection.
- Language: write to customers and the public in ${a.public_language || a.language}, unless a customer writes in another language.
${rules ? `\nRules the founder set, never to be broken:\n\n${rules}\n` : ""}`;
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
export function startCompany(home: string, answers: StartAnswers, now: Date = new Date(), place?: Placement): string[] | null {
  const config = join(home, "config");
  const root = resolve(home, "..");
  const founder = join(root, "founder");
  // A partial restore can lack config/. Never replace the founder's files or start a new team on the old state.
  const prior = [join(founder, "FOUNDER.md"), join(founder, "sender.json"), join(home, "state", "ceo.json")];
  if (!existsSync(config) && prior.some((file) => lstatSync(file, { throwIfNoEntry: false }))) {
    throw new Error("Existing company files found without config/. Restore the original configuration or start in a new installation folder.");
  }
  const a = leadOrder(answers);
  const created = init(home);
  if (!created) return null;
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
  const write = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, 1) + "\n");
  const name = slug(a.company);
  // the company's work folder lies inside the installation, never on a folder of the founder with the same name
  const work = `projects/${name}`;
  mkdirSync(join(root, work), { recursive: true });

  const ceo = read(join(config, "ceo.json"));
  // a company starts with its CEO alone, who does the work and brings in the prepared roles when the work needs them;
  // an employee for one job is the CEO doing the work, a second job is the unit that does it in a team
  const jobs = a.jobs?.length ? a.jobs : null;
  const team = new Set<string>(jobs ? jobs.slice(1).map((j) => JOBS[j].unit) : []);
  const units = (ceo.units ?? {}) as Record<string, Record<string, unknown>>;
  for (const [unit, v] of Object.entries(units)) {
    if (unit.startsWith("_") || typeof v !== "object") continue;
    v.active = team.has(unit);
    if (PICTURES[unit] && !v.picture) v.picture = PICTURES[unit];
    // routine work thinks at medium depth; building and checking keep the deep reasoning
    v.reasoning = planTier("balanced", unit) ? "medium" : "high";
    delete v.connections;
    if (typeof v.work_folder === "string") v.work_folder = work;
    const job = jobs?.slice(1).find((j) => JOBS[j].unit === unit);
    if (job) {
      // posts come on their own every week; everything else starts with an order, so nobody works without work
      const own = job === "social";
      Object.assign(v, { person: JOBS[job].person, title: JOBS[job].label, picture: JOBS[job].picture, fields: [...JOBS[job].fields],
        self_directed: own, wake: own ? "regular" : "order", pipeline: false, outside_actions: false });
      writeFileSync(join(config, "units", `${unit}.md`), secondRole(a, job, JOBS[jobs![0]].person));
    }
  }
  Object.assign(ceo, {
    studio: a.company, founder: a.founder, product: a.company, picture: "penguin", model_plan: "balanced", ...(a.link ? { product_url: webAddress(a.link) } : {}), language: a.language, public_language: a.public_language || a.language,
    activity: a.activity, runtime: a.runtime, ...(a.ai_week ? { token_cap_week: a.ai_week * 1_000_000 } : {}), ...(a.preset ? { freedom: { ...PRESETS[a.preset].freedom } } : {}),
    ...(a.zentrale_language ? { zentrale_language: a.zentrale_language } : {}),
    // each runtime signs in inside the company (tpng setup); without a home Codex would use the founder's own ~/.codex
    runtimes: Object.fromEntries(Object.entries(HOMES).map(([n, home]) => [n, { home, login: n === "codex" ? "subscription" : "api" }])),
    work_folder: work, more_folders: [], test_keys: {},
    // none of the founder's own accounts until they connect one: all=true would hand over every connection of their Codex
    connections: { _note: "all=true: the same connections as in the founder's own Codex or Claude Code.", all: false, apps: {}, mcp: [], plugins: [] },
    deadlines: deadlinesOf(a, now),
    // alone at first, the CEO builds and sells itself
    ceo_does_not_build: false,
  });
  if (jobs) {
    const first = JOBS[jobs[0]];
    // nothing reaches other people without the founder's yes unless they set it so; money only with a budget
    const freedom = { mail: "ask", contact: "ask", post: "ask", publish: "ask", spend: a.budget > 0 ? "ask" : "never", ...a.freedom };
    Object.assign(ceo, { jobs, person: first.person, picture: first.picture, activity: "active", freedom });
  } else delete ceo.person;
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

  writeFileSync(join(config, "GOAL.md"), jobs ? jobGoalFile(a, now) : goalFile(a, now));
  if (jobs) {
    // the employee starts at once: its first evening is no night rest
    const state = join(home, "state", "ceo.json");
    const morning = new Date(now);
    morning.setHours(Number(ceo.night_rest_until ?? 7), 0, 0, 0);
    if (morning <= now) morning.setDate(morning.getDate() + 1);
    write(state, { ...(existsSync(state) ? read(state) : {}), night_until: isoLocal(morning) });
  }
  writeFileSync(join(config, "HANDBOOK.md"), handbookOf(a, units, readFileSync(join(config, "HANDBOOK.md"), "utf8")));

  // in the founder's own language: HQ shows the file to them as "About you"
  const [leads, decides] = ABOUT_FOUNDER[a.language] ?? ABOUT_FOUNDER.English;
  writeFileSync(join(founder, "FOUNDER.md"), `# ${a.founder}\n\n${leads.replace("{company}", a.company)}${a.style ? `\n\n${decides} ${a.style}` : ""}\n`);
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
    jobs ? `Your AI employee: ${[JOBS[jobs[0]].person, ...(on ? [on] : [])].join(", ")}`
      : on ? `Team: the CEO with ${on}` : "Team: the CEO alone for now; it brings in sales, marketing and the other roles when the work needs them",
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
