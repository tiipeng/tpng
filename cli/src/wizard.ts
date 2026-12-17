import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { paths, resolvePath, wantedServices } from "@avs/core";
import { RUNTIMES, which } from "@avs/runtimes";
import { config } from "@avs/server";
import { hqKey, hqSettings, MANIFEST } from "@avs/server/hq/auth";
import { serveSetup } from "@avs/server/hq/setup";
import { shippedTexts, ZENTRALE_LANGUAGES } from "@avs/server/hq/views";
import { HOMES, saveRuntime } from "./runtimes.js";
import { writeWelcome } from "./welcome.js";
import { differences, SetupServices } from "./services.js";
import {
  AI_WEEK, CHANNELS, CUSTOMERS_OWN, goalOf, JOBS, PER_WEEK, guessStart, LANGUAGES, leadOrder, RUNTIME_LABELS, startCompany, webAddress, type JobName, type StartAnswers,
  type StartGuesses,
} from "./start.js";

/**
 * The setup in the browser: tpng without a company opens it. The same questions as tpng start, the AI's own sign-in
 * inside the company, then the company's services; at the end the browser goes on to the company's HQ.
 */

type Runtime = keyof typeof RUNTIME_LABELS;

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
  // Claude Code needs an API key, typed hidden: the page points to the terminal for it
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
    // the setup starts in the Mac's language, or in English; the founder can switch it, and HQ takes the same
    texts: shippedTexts(run.ui) ?? undefined, ui: run.ui, ui_languages: ZENTRALE_LANGUAGES,
    guess: { founder: run.guess.founder ?? "", language: run.ui },
    jobs: (Object.keys(JOBS) as JobName[]).map((value) => {
      const j = JOBS[value];
      return { value, label: j.label, text: j.text, person: j.person, picture: j.picture, duties: j.duties, counts: j.counts,
        first: j.first.replace("the founder's", "your"), freedom: Object.entries(j.freedom).map(([action, label]) => ({ action, label })) };
    }),
    channels: CHANNELS, per_week: PER_WEEK, ai_week: AI_WEEK,
    page: run.page,
    languages: LANGUAGES, customers_own: CUSTOMERS_OWN,
    runtimes: installed.map((value) => ({ value, label: RUNTIME_LABELS[value] })),
    company: c ? { name: c.studio, goal: run.made?.goal ?? null, team, person: c.person ?? null } : null,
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

const LEVELS = ["self", "ask", "never"] as const;

/** The company from the page's answers: an AI employee for the chosen job, made by the same code as tpng start. */
export function makeCompany(body: unknown): void {
  if (companyExists()) throw new Error("There is a company here already.");
  const a = (body ?? {}) as Record<string, unknown>;
  const company = text(a.company);
  if (!company) throw new Error("The company needs a name.");
  const jobs = (Array.isArray(a.jobs) ? a.jobs : []).filter((j, i, all): j is JobName => j in JOBS && all.indexOf(j) === i).slice(0, 2);
  if (!jobs.length) throw new Error("Choose the work your employee takes over.");
  const said = (v: unknown): StartAnswers["detail"] => {
    const d = (v ?? {}) as Record<string, unknown>;
    return { channels: (Array.isArray(d.channels) ? d.channels : []).filter((c): c is string => CHANNELS.includes(c as string)),
      per_week: PER_WEEK.includes(Number(d.per_week)) ? Number(d.per_week) : undefined, tool: text(d.tool) || undefined,
      describe: text(d.describe) || undefined };
  };
  const freedom = Object.fromEntries(Object.entries((a.freedom ?? {}) as Record<string, unknown>)
    .filter(([k, v]) => ["mail", "post", "publish"].includes(k) && LEVELS.includes(v as never)));
  const language = text(a.language) || "English";
  const answers = leadOrder({
    company, founder: text(a.founder) || run.guess.founder || "Founder", template: "own", jobs, what: text(a.what), who: "",
    link: text(a.link) || undefined, language, public_language: text(a.public_language) || language, budget: 0, activity: "active", rules: [],
    ai_week: Number(pick(a.ai_week, AI_WEEK.map((w) => w.value), "30")),
    zentrale_language: run.ui, runtime: pick(a.runtime, Object.keys(RUNTIME_LABELS) as Runtime[], "codex"),
    detail: said(a.detail), second: said(a.second),
    freedom: freedom as StartAnswers["freedom"],
  });
  if (!startCompany(paths.home, answers)) throw new Error("There is a company here already.");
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

let launching: Promise<{ zentrale: string }> | null = null;

/** Two clicks during startup must share the same result and rollback. */
export function launch(wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<{ zentrale: string }> {
  return launching ??= startServices(wait).finally(() => { launching = null; });
}

async function startServices(wait: (ms: number) => Promise<unknown>): Promise<{ zentrale: string }> {
  if (!signInState()?.ready) throw new Error("Sign in first.");
  startWelcome();
  await Promise.race([welcome.writing, wait(150_000)]);
  const jobs = new SetupServices();
  const base = `http://127.0.0.1:${hqSettings.port}`;
  try {
    jobs.start("hq");
    const deadline = Date.now() + 30_000;
    for (let i = 0; ; i++) {
      if (i >= 60 || Date.now() >= deadline) throw new Error("HQ did not start. Check tpng services and try again.");
      const ready = await fetch(base + "/manifest.json", { redirect: "error", signal: AbortSignal.timeout(1000) })
        .then(async (r) => {
          if (!r.ok) return false;
          const manifest = await r.json();
          return manifest !== null && typeof manifest === "object" && "name" in manifest && "start_url" in manifest
            && manifest.name === MANIFEST.name && manifest.start_url === MANIFEST.start_url;
        }).catch(() => false);
      if (ready) break;
      await wait(500);
    }
    // No company work until the founder can see HQ and the other services are in place.
    for (const name of wantedServices()) if (name !== "hq" && name !== "service") jobs.start(name);
    const zentrale = `${base}/signin?t=${encodeURIComponent(hqKey.key())}`;
    jobs.start("service");
    run.started = true;
    return { zentrale };
  } catch (e) {
    const left = jobs.rollback();
    if (left.length) throw new Error(`${e instanceof Error ? e.message : e} Could not restore ${left.join(", ")}.`, { cause: e });
    throw e;
  }
}

/** Runs the setup in the browser until the company's HQ has taken over or Ctrl+C stops it. */
export function runSetup(print: (line: string) => void): Promise<number> {
  const guess = guessStart();
  Object.assign(run, { guess, made: null, login: null, url: null, error: null, started: false, page: null,
    ui: ZENTRALE_LANGUAGES.includes(guess.language ?? "") ? guess.language : "English" });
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
