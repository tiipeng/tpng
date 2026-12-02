import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { paths, resolvePath, wantedServices } from "@avs/core";
import { RUNTIMES, which } from "@avs/runtimes";
import { config } from "@avs/server";
import { PRESETS } from "@avs/server/agents/company/freedom";
import { hqKey, hqSettings } from "@avs/server/hq/auth";
import { serveSetup } from "@avs/server/hq/setup";
import { shippedTexts } from "@avs/server/hq/views";
import { HOMES, saveRuntime } from "./runtimes.js";
import { differences, installService } from "./services.js";
import {
  BUDGETS, CUSTOMERS_OWN, goalOf, guessStart, LANGUAGES, PRESET_CHOICES, RUNTIME_LABELS, STAGES, startCompany, TEMPLATES,
  type StageName, type StartAnswers, type StartGuesses, type TemplateName,
} from "./start.js";

/**
 * The setup in the browser: tpng without a company opens it. The same questions as tpng start, the AI's own sign-in
 * inside the company, then the company's services; at the end the browser goes on to the company's Zentrale.
 */

type Runtime = keyof typeof RUNTIME_LABELS;

/** One setup run: what it made and the sign-in running right now. */
const run: { guess: StartGuesses; made: { goal: string } | null; login: ChildProcess | null; url: string | null;
  error: string | null; started: boolean } = { guess: {}, made: null, login: null, url: null, error: null, started: false };

const companyExists = () => existsSync(join(paths.config, "ceo.json"));

/** A company is there but its service is not installed yet: the setup goes on where it stopped. */
export const setupOpen = (): boolean => !companyExists() || differences("service").includes("not installed");

function signInState() {
  if (!companyExists()) return null;
  const c = config();
  const runtime = (c.runtime || "codex") as Runtime;
  const ready = RUNTIMES[runtime].ready(c)[0];
  // Claude Code and Gemini CLI sign in with their own window or a token: the page points to the terminal for them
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
    texts: shippedTexts(run.guess.language ?? "") ?? undefined,
    guess: { founder: run.guess.founder ?? "", language: run.guess.language && LANGUAGES.includes(run.guess.language) ? run.guess.language : "English" },
    kinds: (Object.keys(TEMPLATES) as TemplateName[]).map((value) => {
      const t = TEMPLATES[value];
      return { value, label: t.label, ask: "ask" in t ? t.ask : null };
    }),
    stages: (Object.keys(STAGES) as StageName[]).map((value) => ({ value, label: STAGES[value].label })),
    languages: LANGUAGES, customers_own: CUSTOMERS_OWN, budgets: BUDGETS, presets: PRESET_CHOICES,
    runtimes: installed.map((value) => ({ value, label: RUNTIME_LABELS[value] })),
    company: c ? { name: c.studio, goal: run.made?.goal ?? null, team } : null,
    sign_in: signInState(),
    started: run.started,
  };
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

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
    goal: template === "own" ? text(a.goal) : undefined, stage: pick(a.stage, Object.keys(STAGES) as StageName[], "launched"),
    language, public_language: text(a.public_language) || language, budget: Math.max(0, Number(a.budget) || 0),
    activity: PRESETS[preset].activity as StartAnswers["activity"], preset, rules: text(a.never) ? [text(a.never)] : [],
    runtime: pick(a.runtime, Object.keys(RUNTIME_LABELS) as Runtime[], "codex"),
  };
  const lines = startCompany(paths.home, answers);
  if (!lines) throw new Error("There is a company here already.");
  run.made = { goal: goalOf(answers) };
}

/** Starts the AI's own sign-in in the company's agent home; Codex opens the browser for it itself. */
export function startSignIn(): void {
  const s = signInState();
  if (!s) throw new Error("Set up the company first.");
  if (s.ready || run.login || s.terminal) return;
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

/** Starts the company's services and waits for its Zentrale; answers the link that signs this browser in there. */
export async function launch(wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<{ zentrale: string }> {
  if (!signInState()?.ready) throw new Error("Sign in first.");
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

/** Runs the setup in the browser until the company's Zentrale has taken over or Ctrl+C stops it. */
export function runSetup(print: (line: string) => void): Promise<number> {
  Object.assign(run, { guess: guessStart(), made: null, login: null, url: null, error: null, started: false });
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
      signIn: () => {
        startSignIn();
        return setupState();
      },
      launch: async () => {
        const r = await launch();
        // the page goes on to the Zentrale; this setup ends a moment later
        setTimeout(() => {
          print("\nYour company runs. Talk to your CEO: tpng. Its Zentrale: tpng zentrale.");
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
