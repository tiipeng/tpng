import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { paths, resolvePath, wantedServices } from "@avs/core";
import { RUNTIMES, which } from "@avs/runtimes";
import { config } from "@avs/server";
import { PRESETS } from "@avs/server/agents/company/freedom";
import { hqKey, hqSettings } from "@avs/server/hq/auth";
import { serveSetup } from "@avs/server/hq/setup";
import { shippedTexts, ZENTRALE_LANGUAGES } from "@avs/server/hq/views";
import { HOMES, saveRuntime } from "./runtimes.js";
import { writeWelcome } from "./welcome.js";
import { differences, installService } from "./services.js";
import {
  BUDGETS, CUSTOMERS_OWN, DOES, goalOf, PICTURES, guessStart, LANGUAGES, PRESET_CHOICES, RUNTIME_LABELS, STAGES, startCompany, TEMPLATES, webAddress,
  type StageName, type StartAnswers, type StartGuesses, type TemplateName,
} from "./start.js";

/**
 * The setup in the browser: tpng without a company opens it. The same questions as tpng start, the AI's own sign-in
 * inside the company, then the company's services; at the end the browser goes on to the company's HQ.
 */

type Runtime = keyof typeof RUNTIME_LABELS;

/** The measured numbers in plain words. */
const METRICS: Record<string, string> = {
  waitlist_signups: "people on the waiting list", qualified_conversations: "real conversations with customers",
  paying_customers: "paying customers", revenue_eur: "revenue", new_customers: "new customers the team won",
};

/** The team as the example company has it: who is called what. */
function people(): Record<string, { person: string; title: string }> {
  const file = companyExists() ? join(paths.config, "ceo.json") : join(paths.code, "example", "config", "ceo.json");
  const units = (JSON.parse(readFileSync(file, "utf8")) as { units?: Record<string, { person?: string; title?: string } | string> }).units ?? {};
  return Object.fromEntries(Object.entries(units).filter(([k, v]) => !k.startsWith("_") && typeof v === "object")
    .map(([k, v]) => [k, { person: (v as { person?: string }).person ?? k, title: (v as { title?: string }).title ?? k }]));
}

/** One setup run: what it made and the sign-in running right now. */
const run: { guess: StartGuesses; made: { goal: string } | null; login: ChildProcess | null; url: string | null;
  error: string | null; started: boolean; page: Page | null; ui: string } = { guess: {}, made: null, login: null, url: null, error: null,
  started: false, page: null, ui: "English" };

/** The CEO's welcome while it is being written (it starts once the AI is signed in), and when it is done. */
const welcome: { writing: Promise<unknown> | null; done: boolean } = { writing: null, done: false };
function startWelcome(): void {
  if (welcome.writing) return;
  welcome.writing = writeWelcome().then(() => (welcome.done = true), () => (welcome.done = true));
}

/** What the product's own page says about it. */
export interface Page { url: string; title: string; description: string; site: string }

const companyExists = () => existsSync(join(paths.config, "ceo.json"));

/** A company is there but its service is not installed yet: the setup goes on where it stopped. */
export const setupOpen = (): boolean => !companyExists() || differences("service").includes("not installed");

function signInState() {
  if (!companyExists()) return null;
  const c = config();
  const runtime = (c.runtime || "codex") as Runtime;
  const ready = RUNTIMES[runtime].ready(c)[0];
  // the CEO starts writing its welcome as soon as it can: while the founder is still on the last screens
  if (ready) startWelcome();
  // Claude Code signs in with its own window and a token: the page points to the terminal for it
  return { runtime, title: RUNTIMES[runtime].title, ready, busy: Boolean(run.login) && !ready, url: run.url, error: run.error,
    terminal: runtime !== "codex" };
}

/** Everything the setup page shows. */
export function setupState(): Record<string, unknown> {
  const c = companyExists() ? config() : null;
  const installed = run.guess.runtimes?.length ? run.guess.runtimes : (Object.keys(RUNTIME_LABELS) as Runtime[]);
  const team = c ? Object.values(c.units ?? {}).filter((u): u is Exclude<typeof u, string> => typeof u === "object" && Boolean(u.active))
    .map((u) => `${u.person ?? ""} (${u.title ?? ""})`) : [];
  return {
    setup: true,
    // the setup starts in English; the founder switches its language, and HQ takes the same
    texts: shippedTexts(run.ui) ?? undefined, ui: run.ui, ui_languages: ZENTRALE_LANGUAGES,
    guess: { founder: run.guess.founder ?? "", language: run.ui },
    kinds: (Object.keys(TEMPLATES) as TemplateName[]).map((value) => {
      const t = TEMPLATES[value];
      const who = people();
      return { value, label: t.label, ask: "ask" in t ? t.ask : null, goal: t.goal, price: t.price, contact: t.contact, sale: t.sale,
        team: t.team.filter((u) => who[u]).map((u) => ({ unit: u, ...who[u], does: DOES[u] ?? "", picture: PICTURES[u] ?? null })) };
    }),
    stages: (Object.keys(STAGES) as StageName[]).map((value) => {
      const st = STAGES[value];
      return { value, label: st.label, next: st.next.trim(), metrics: st.metrics.map(([m]) => METRICS[m] ?? m),
        deadlines: st.deadlines.map(([after, what]) => ({ after, what: what.replace(/ \(`.*$/, "") })) };
    }),
    page: run.page,
    languages: LANGUAGES, customers_own: CUSTOMERS_OWN, budgets: BUDGETS, presets: PRESET_CHOICES,
    runtimes: installed.map((value) => ({ value, label: RUNTIME_LABELS[value] })),
    company: c ? { name: c.studio, goal: run.made?.goal ?? null, team } : null,
    sign_in: signInState(),
    welcome: { writing: Boolean(welcome.writing) && !welcome.done, done: welcome.done },
    started: run.started,
  };
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

/** The language the setup and later HQ show themselves in. */
export function chooseLanguage(body: unknown): void {
  const language = text((body as { language?: unknown } | null)?.language);
  if (!ZENTRALE_LANGUAGES.includes(language)) throw new Error("This language is not available yet.");
  run.ui = language;
}

/** The company from the page's answers, made like tpng start makes it. */
export function makeCompany(body: unknown): void {
  if (companyExists()) throw new Error("There is a company here already.");
  const a = (body ?? {}) as Record<string, unknown>;
  const company = text(a.company);
  if (!company) throw new Error("The company needs a name.");
  const template = pick(a.template, Object.keys(TEMPLATES) as TemplateName[], "saas");
  const preset = pick(a.preset, ["careful", "balanced", "free"] as const, "balanced");
  const language = text(a.language) || "English";
  const answers: StartAnswers = {
    company, founder: text(a.founder) || run.guess.founder || "Founder", template, what: text(a.what), who: text(a.who),
    link: text(a.link) || undefined, price: text(a.price) || undefined, tried: text(a.tried) || undefined,
    goal: template === "own" ? text(a.goal) : undefined, stage: pick(a.stage, Object.keys(STAGES) as StageName[], "launched"),
    language, public_language: text(a.public_language) || language, budget: Math.max(0, Number(a.budget) || 0),
    activity: PRESETS[preset].activity as StartAnswers["activity"], preset, rules: text(a.never) ? [text(a.never)] : [], zentrale_language: run.ui,
    runtime: pick(a.runtime, Object.keys(RUNTIME_LABELS) as Runtime[], "codex"),
  };
  const lines = startCompany(paths.home, answers);
  if (!lines) throw new Error("There is a company here already.");
  run.made = { goal: goalOf(answers) };
}

const tag = (html: string, re: RegExp) => decode(re.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&nbsp;/g, " ");
const meta = (name: string) => new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i");
const metaFirst = (name: string) => new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["']`, "i");

/**
 * Reads the product's page the founder named: its title and description, so the setup can show what the team will
 * find there. Only http(s), a few seconds, the first megabyte.
 */
export async function readPage(link: string, get: typeof fetch = fetch): Promise<Page> {
  const url = webAddress(link);
  let host: string;
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) throw new Error();
    host = u.hostname.replace(/^www\./, "");
  } catch {
    throw new Error("That does not look like a web address.");
  }
  let r: Response;
  try {
    r = await get(url, { redirect: "follow", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0 (Macintosh) tpng-setup" } });
  } catch {
    throw new Error("The page did not answer. Check the address, or go on without it.");
  }
  if (!r.ok) throw new Error(`The page answered with ${r.status}. Check the address, or go on without it.`);
  const html = (await r.text()).slice(0, 1_000_000);
  const pick = (name: string) => tag(html, meta(name)) || tag(html, metaFirst(name));
  run.page = { url: r.url || url, site: pick("og:site_name") || host, title: pick("og:title") || tag(html, /<title[^>]*>([^<]*)<\/title>/i) || host,
    description: pick("og:description") || pick("description") };
  return run.page;
}

/** Starts the AI's own sign-in in the company's agent home; Codex opens the browser for it itself. */
export function startSignIn(): void {
  const s = signInState();
  if (!s) throw new Error("Set up the company first.");
  if (s.ready || run.login || s.terminal) return;
  if (which("codex") === "codex") {
    run.error = "Codex is not installed on this Mac yet. Run this in the terminal, then try again: npm install -g @openai/codex";
    return;
  }
  const home = resolvePath(HOMES.codex);
  mkdirSync(home, { recursive: true });
  Object.assign(run, { url: null, error: null });
  const p = spawn(which("codex"), ["login"], { env: { ...process.env, CODEX_HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
  const read = (b: Buffer) => {
    const m = /https:\/\/auth\.openai\.com\/\S+/.exec(b.toString());
    if (m && !run.url) run.url = m[0];
  };
  p.stdout.on("data", read);
  p.stderr.on("data", read);
  p.on("error", (e) => Object.assign(run, { login: null, error: `Codex could not start: ${e.message}` }));
  p.on("exit", () => {
    run.login = null;
    if (RUNTIMES.codex.ready(config())[0]) saveRuntime("codex", "subscription");
    else run.error = "The sign-in did not finish. Try again.";
  });
  run.login = p;
}

/** Starts the company's services and waits for its HQ; answers the link that signs this browser in there. */
export async function launch(wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<{ zentrale: string }> {
  if (!signInState()?.ready) throw new Error("Sign in first.");
  startWelcome();
  await Promise.race([welcome.writing, wait(150_000)]);
  for (const name of wantedServices()) {
    const r = installService(name);
    if (!r.endsWith(" installed")) throw new Error(r);
  }
  run.started = true;
  const base = `http://127.0.0.1:${hqSettings.port}`;
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + "/manifest.json").then((r) => r.ok, () => false)) break;
    await wait(500);
  }
  return { zentrale: `${base}/signin?t=${encodeURIComponent(hqKey.key())}` };
}

/** Runs the setup in the browser until the company's HQ has taken over or Ctrl+C stops it. */
export function runSetup(print: (line: string) => void): Promise<number> {
  Object.assign(run, { guess: guessStart(), made: null, login: null, url: null, error: null, started: false, page: null, ui: "English" });
  Object.assign(welcome, { writing: null, done: false });
  const key = randomBytes(24).toString("base64url");
  return new Promise((resolve) => {
    let finished = false;
    const finish = (code: number) => {
      if (finished) return;
      finished = true;
      run.login?.kill();
      server.close();
      resolve(code);
    };
    const server = serveSetup(key, {
      state: setupState,
      company: (body) => {
        makeCompany(body);
        return setupState();
      },
      read: (body) => readPage(text((body as { link?: unknown } | null)?.link)),
      language: (body) => {
        chooseLanguage(body);
        return setupState();
      },
      signIn: () => {
        startSignIn();
        return setupState();
      },
      launch: async () => {
        const r = await launch();
        // the page goes on to HQ; this setup ends a moment later
        setTimeout(() => {
          print("\nYour company runs. Talk to your CEO: tpng. Its HQ: tpng hq.");
          finish(0);
        }, 3000).unref();
        return r;
      },
    }, (port) => {
      const url = `http://127.0.0.1:${port}/signin?t=${key}`;
      const opened = spawnSync("open", [url]).status === 0;
      print(opened ? "The setup opened in your browser." : `Open this link in a browser on this Mac:\n${url}`);
      print("It ends by itself when your company runs. Ctrl+C stops it. Prefer the terminal: tpng start");
    });
    process.once("SIGINT", () => {
      print("");
      finish(130);
    });
  });
}
