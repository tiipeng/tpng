import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, type WriteStream, createWriteStream } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { instance, isoLocal, log, parseIso, paths, readJson, readText, sleep, strftime, writeJson } from "@avs/core";
import { agentSetup, closedPaths, which } from "@avs/runtimes";
import { maintenanceAnswerSchema } from "@avs/shared";
import { companyTools, config, inform, notify } from "../agents/ceo/settings.js";
import { fill } from "../agents/frame.js";
import { deliver } from "../agents/units/messages.js";
import { requestRestart } from "../restart.js";

/**
 * Maintenance round in Codex, its own service checked every quarter of an hour, independent of the company's service.
 *
 * It runs in Codex in the main folder, as a named session through its own `codex app-server`, so the founder can follow
 * it in the Codex app. It is always the same session: the shell remembers the id in state/maintenance.json and resumes
 * it every round. If the Codex app holds the session open right now, the round waits until it is free, and is skipped
 * otherwise; there is never a second session. If the session is gone, a new one begins. Codex reads errors, repairs
 * the shell with a test, commits and answers requests to development. Only this code may restart, not Codex: only
 * when the shell's code has changed and no block is running. The founder only hears something when something was
 * repaired or they are needed.
 */

export const maintenanceSettings = {
  /** At most this long waiting for a free moment for the restart. */
  waitMinutes: 15,
  runMinutes: 60,
  name: "Maintenance round",
  /** This long the round waits when the Codex app holds the session open (until shortly before the next). */
  busyMinutes: 150,
  busyPause: 300,
  /** This many times the shell follows up in the same session while requests to development are open. */
  followUps: 3,
};

/** Lines of service.log that mean something went wrong; only they, open requests or a day without a round start one. */
const TROUBLE = /without answer|aborted|stopped:|stack|error|failed|exception|timed out|hang/i;
/** An outside service that was not reachable for a while (log.ts outage): a network matter, nothing the round can repair. */
const OUTAGE = /not reachable|reachable again/i;
const lastRoundFile = () => join(paths.state, "maintenance_last.json");
/** The line every commit of the round ends with (see PROMPT). */
const ROUND_MARK = "Co-Authored-By: Codex maintenance round";

/** How often a round may run for problems in the log or requests it already saw; a new request does not wait for it. */
const ROUND_HOURS = 3;

/**
 * Why a round should run now, or null: the first round, a day since the last one, a request to development the last
 * round did not see yet (checked every quarter of an hour, so a request does not wait hours), or, at most every
 * ROUND_HOURS, requests still open or problem lines in the log since the last round. A round that only finds nothing
 * costs Codex blocks for nothing.
 */
export function reasonToRun(since: string | null, nowTime = new Date(), seen: string[] = []): string | null {
  if (!since) return "first round";
  const hours = (nowTime.getTime() - parseIso(since).getTime()) / 3600_000;
  if (hours > 24) return "a day since the last round";
  const open = maintenance.openWishes();
  if (open.some((w) => !seen.includes(w))) return "a new request to development";
  if (hours < ROUND_HOURS) return null;
  if (open.length) return "open requests to development";
  const trouble = readText(join(paths.logs, "service.log")).split("\n").filter((l) => l.slice(0, 25) >= since && TROUBLE.test(l) && !OUTAGE.test(l));
  return trouble.length ? `${trouble.length} problem line(s) in the log` : null;
}

/** The folders that hold the shell's code; a change there needs a build and a restart. */
const CODE_FOLDERS = ["cli/", "server/", "packages/", "ui/"];

const FOLLOW_UP_TEXT = `Still open with "Who: Development": {open_count}.
A request to development is work, not a checklist item. Work on it now as under 2 until it is done, or set, with a reason, "back to the company" or "waiting for {founder}" (only money, budget, approvals, and keys or entries in {company}/instance.json, which only {founder} sets). If it is not finished in this round, commit the finished part with a test and add state and next step to the status line after "open". Answer in the schema again.`;

const PROMPT = `You are the maintenance round of the AI Venture Studio of {founder}. You work in the main folder {repo} on branch main; the service {service}.service runs there. First read AGENTS.md, then the newest entries in {history}/DECISIONS.md.

Check the time since your last round:
- {logs}/service.log: "without answer", "aborted", "stopped", "idle", stack traces, errors.
- {state}/ceo.json and {state}/units/*.json: errors, stopped, retry_after, blocks that do not end.
- {wishes}: entries with "Status: open" and "Who: Development".

Then:
1. If something in the shell (cli/, server/, packages/, ui/, {company}/units/*.md) is broken, repair it: first a test that shows the error, then the fix, then \`npm run check\`. Everything must be green. Commit only the files you changed (git add with path), never with -A. The message ends with the line \`Co-Authored-By: Codex maintenance round\`. You do not restart the service; the script does that after you.
2. Requests with "Who: Development": if the shell itself must change for it (code, permissions, keys), and it costs no money, needs no new account, changes no limit in {company}/GOAL.md and nothing in {company}/ceo.json, touches no production service and sends nothing to third parties: do it as under 1. If the company can do it itself (install tools in {company_tools_dir}, read the shell, research), give it back. If it costs money or needs an approval only {founder} can give (new account, sign-in, access), or a key in the keychain or an entry in {company}/instance.json, which only {founder} sets, name it in the field for_founder with the exact steps and set "waiting for {founder}". Everything else you decide yourself: the company makes every decision except approvals and budget. The studio mail, the mail path and the shell's code are the shell itself, not someone else's production service: changes to them are your job. Afterwards replace only the line "- Status: open" of the entry with "- Status: done (date, maintenance round): …", "- Status: back to the company (…): …" or "- Status: waiting for {founder}: …".
3. If nothing is broken and nothing is open, change nothing.

Do not touch: the oversight rules (packages/runtimes/src/oversight.ts, {company}/oversight.json) and {company}/instance.json (rules and binding to the founder), {company}/GOAL.md, {company}/ceo.json, money, accounts, production services on this machine that are not part of AVS, .state/. Do not read or output secrets, no messages to third parties, push nothing. You write business solutions nowhere; the company finds them itself.

Code, comments, tests and commit messages in English. Answer in the schema: repaired (what you changed, briefly per entry, otherwise empty), for_founder (only money beyond the budget or what really only a human can do, such as a sign-in, an identity check or storing a key; never a yes or a confirmation; otherwise empty), report (two sentences for the log). Write repaired and for_founder in {language}; {founder} reads them.`;

class Busy extends Error {}

export function blocksRunning(): boolean {
  const unitsFolder = join(paths.state, "units");
  const files = [join(paths.state, "ceo.json"), ...(existsSync(unitsFolder)
    ? readdirSync(unitsFolder).filter((n) => n.endsWith(".json")).map((n) => join(unitsFolder, n)) : [])];
  for (const f of files) {
    try {
      const d = JSON.parse(readFileSync(f, "utf8"));
      if (d && typeof d === "object" && !Array.isArray(d) && d.block) return true;
    } catch (e) {
      // no state yet: this one never worked, as in a new company; a half-written file counts as running
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return true;
    }
  }
  return false;
}

export const wishesPath = (): string => join(config().memory, "REQUESTS.md");

export function prompt(): string {
  const c = config();
  return fill(PROMPT, { repo: paths.code, company: paths.config, logs: paths.logs, state: paths.state, wishes: maintenance.wishesPath(),
    founder: c.founder, service: instance.servicePrefix, company_tools_dir: companyTools(), history: paths.history,
    language: c.language ?? "English" });
}

/** Title and status line of every entry with "Who: Development". */
export function developmentWishes(): [string, string][] {
  let text: string;
  try {
    text = readFileSync(maintenance.wishesPath(), "utf8");
  } catch {
    return [];
  }
  return ("\n" + text).split("\n## ").slice(1).filter((s) => s.includes("\n- Who: Development"))
    .map((s) => [s.split("\n", 1)[0].replace(/^[# ]+/, "").trim(), (/\n- Status: (.*)/.exec(s)?.[1] ?? "").trim()]);
}

/** Titles of the entries with "Who: Development" whose status still begins with "open". */
export function openWishes(): string[] {
  return developmentWishes().filter(([, status]) => status.startsWith("open")).map(([title]) => title);
}

/**
 * The CEO wrote the requests to development; whatever the round answered wakes it, so an answer never waits in a file
 * no one reads while the units wait for it.
 */
export function reportAnswers(openBefore: string[]): void {
  const founder = config().founder;
  for (const [title, status] of maintenance.wishes()) {
    if (!openBefore.includes(title) || status.startsWith("open")) continue;
    deliver("shell", "ceo", `Development answered your request "${title}": ${status}\n\nDecide the next step: the company `
      + `does it, or, if only ${founder} can do it, ask ${founder} with a founder task.`, true);
  }
}

const sessionFile = () => join(paths.state, "maintenance.json");

function rememberedSession(): string | null {
  try {
    const d = JSON.parse(readFileSync(sessionFile(), "utf8"));
    return d && typeof d === "object" && typeof d.thread === "string" && d.thread ? d.thread : null;
  } catch {
    return null;
  }
}

function rememberSession(thread: string): void {
  const tmp = sessionFile() + ".tmp";
  writeFileSync(tmp, JSON.stringify({ thread }));
  renameSync(tmp, sessionFile());
}

/** Its own codex app-server instead of codex exec: the Codex app hides sessions from exec, and the founder wants to follow the round there. */
export function serverCmd(): string[] {
  const fs: Record<string, string> = {};
  const own = [paths.code, join(paths.code, ".git"), paths.home, config().memory];
  // the user folder stays closed except the installation, the code and the build tools; in the code the folder .state
  // belongs to services outside AVS and stays closed too
  for (const s of closedPaths(own, [join(paths.code, ".state")])) fs[s] = "deny";
  for (const d of own) fs[d] = "write";
  return [which("codex"), "app-server", "-c", 'approval_policy="never"', "-c", 'default_permissions="maintenance"',
    "-c", 'permissions.maintenance.extends=":workspace"',
    "-c", `permissions.maintenance.filesystem={${Object.entries(fs).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(",")}}`,
    "-c", "permissions.maintenance.network.enabled=true", // check delivery and providers live
    "-c", 'model_reasoning_effort="high"', "-c", "features.goals=false"];
}

type Message = Record<string, unknown> & { id?: number; method?: string; error?: unknown; result?: Record<string, unknown>;
  params?: Record<string, unknown> };

/**
 * Runs the round in the remembered session through the app server (otherwise in a new, named one) and writes the last
 * answer to out. Returns 0, "busy", "time limit" or an error text.
 */
export async function runRound(out: string, events: WriteStream, name: string, env: NodeJS.ProcessEnv | undefined,
  timeoutSeconds: number): Promise<number | string> {
  const p = spawn(maintenance.serverCmd()[0], maintenance.serverCmd().slice(1), { cwd: paths.code, env, stdio: ["pipe", "pipe", "ignore"] });
  const queue: (string | null)[] = [];
  let wake: (() => void) | null = null;
  const rl = createInterface({ input: p.stdout! });
  rl.on("line", (z) => {
    queue.push(z);
    wake?.();
  });
  rl.on("close", () => {
    queue.push(null);
    wake?.();
  });
  p.on("error", () => {
    queue.push(null);
    wake?.();
  });
  let end = Date.now() + timeoutSeconds * 1000;
  let nr = 0;
  const send = (method: string, params: unknown, notification = false): number => {
    const msg: Record<string, unknown> = { method, params };
    if (!notification) msg.id = ++nr;
    p.stdin!.write(JSON.stringify(msg) + "\n");
    return nr;
  };
  const next = async (): Promise<string | null> => {
    while (!queue.length) {
      const left = end - Date.now();
      if (left <= 0) throw new TimeoutError();
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, Math.max(100, left));
      });
      wake = null;
    }
    return queue.shift() as string | null;
  };
  const until = async (pred: (m: Message) => boolean): Promise<Message> => {
    for (;;) {
      const z = await next();
      if (z === null) throw new Error("app server ended");
      events.write(z + "\n");
      const m = JSON.parse(z) as Message;
      if ("id" in m && "method" in m) {
        // a question from the server: there are no approvals in the round
        p.stdin!.write(JSON.stringify({ id: m.id, error: { code: -32601, message: "no questions" } }) + "\n");
        continue;
      }
      if (m.error) throw new Error(JSON.stringify(m.error).slice(0, 300));
      if (pred(m)) return m;
    }
  };
  let last: string | null = null;
  let code: number | string;
  try {
    let i = send("initialize", { clientInfo: { name: "avs_maintenance", title: "Maintenance round", version: "1" } });
    await until((m) => m.id === i);
    send("initialized", {}, true);
    /** null if the session continues; "busy" if the Codex app holds it open; otherwise "gone". */
    const resume = async (t: string): Promise<string | null> => {
      const id = send("thread/resume", { threadId: t, cwd: paths.code, approvalPolicy: "never", excludeTurns: true });
      try {
        await until((m) => m.id === id);
        return null;
      } catch (e) {
        if ((e as Error).message.includes("app server ended") || e instanceof TimeoutError) throw e;
        return (e as Error).message.includes("active writer") ? "busy" : "gone";
      }
    };
    let tid = rememberedSession();
    const busyUntil = Date.now() + maintenanceSettings.busyMinutes * 60_000;
    while (tid) {
      end = Date.now() + timeoutSeconds * 1000; // waiting does not count toward the round's run time
      const cause = await resume(tid);
      if (cause === null) break;
      if (cause === "gone") tid = null;
      else if (Date.now() >= busyUntil) throw new Busy();
      else await sleep(maintenanceSettings.busyPause);
    }
    end = Date.now() + timeoutSeconds * 1000;
    if (!tid) {
      i = send("thread/start", { cwd: paths.code, approvalPolicy: "never" });
      tid = ((await until((m) => m.id === i)).result as { thread: { id: string } }).thread.id;
      i = send("thread/name/set", { threadId: tid, name });
      await until((m) => m.id === i);
      rememberSession(tid);
    }
    let text = `New round, ${strftime(new Date(), "%d.%m.%Y %H:%M")}.\n\n${maintenance.prompt()}`;
    let rounds = 0;
    let status: string | null = null;
    for (;;) {
      i = send("turn/start", { threadId: tid, input: [{ type: "text", text }], outputSchema: maintenanceAnswerSchema() });
      await until((m) => m.id === i);
      status = null;
      while (status === null) {
        const m = await until((x) => x.method === "item/completed" || x.method === "turn/completed");
        const item = (m.params?.item ?? {}) as { type?: string; text?: string };
        if (item.type === "agentMessage") last = item.text ?? last;
        if (m.method === "turn/completed") {
          const turn = m.params?.turn as { status?: string; items?: { type?: string; text?: string }[] };
          for (const it of turn.items ?? []) if (it.type === "agentMessage") last = it.text || last;
          status = turn.status ?? "unknown";
        }
      }
      rounds++;
      const open = status === "completed" ? maintenance.openWishes() : [];
      if (!open.length || rounds > maintenanceSettings.followUps) break; // don't leave open requests until the next round
      text = fill(FOLLOW_UP_TEXT, { open_count: open.join("; "), founder: config().founder });
    }
    code = status === "completed" ? 0 : `Turn ${status}`;
  } catch (e) {
    if (e instanceof Busy) code = "busy";
    else if (e instanceof TimeoutError) code = "time limit";
    else code = `Error: ${String((e as Error).message).slice(0, 200)}`;
  } finally {
    p.kill("SIGTERM");
    const ended = await Promise.race([new Promise<boolean>((r) => p.once("exit", () => r(true))),
      new Promise<boolean>((r) => setTimeout(() => r(false), 10_000))]);
    if (!ended && p.exitCode === null) p.kill("SIGKILL");
    rl.close();
  }
  if (last) writeFileSync(out, last);
  return code;
}

class TimeoutError extends Error {}

/**
 * Files the maintenance round must not change: the oversight, the agents' sandbox and keychain rules, the credentials
 * and this guard. Whatever it changed there is taken back after the round, and the founder hears of it. Repairs to
 * these files are for the founder or development.
 */
export const PROTECTED = ["packages/runtimes/src/oversight.ts", "packages/runtimes/src/codex.ts", "packages/runtimes/src/claude.ts",
  "packages/runtimes/src/environment.ts", "packages/core/src/credentials.ts", "server/src/oversight/maintenance.ts"];

/** Restores the protected files to their state before the round; returns the ones it had to restore. */
export function guardProtected(before: string): string[] {
  if (!before) return [];
  const git = (...args: string[]) => spawnSync("git", ["-C", paths.code, ...args], { encoding: "utf8" });
  const pending = git("status", "--porcelain").stdout.split("\n").filter(Boolean).map((l) => l.slice(3).trim());
  const touched: string[] = [];
  let committed = false;
  for (const f of PROTECTED) {
    // the commits since the round began that changed the file, newest first; another's commit (with its own co-author
    // line) that landed meanwhile is not the round's and stays
    const commits = git("log", "--format=%H%x00%B%x01", `${before}..HEAD`, "--", f).stdout.split("\x01")
      .map((x) => x.trim()).filter(Boolean).map((x) => x.split("\0") as [string, string]);
    const foreign = (msg: string) => /Co-Authored-By:/i.test(msg) && !msg.includes(ROUND_MARK);
    const byRound = commits.some(([, msg]) => !foreign(msg));
    if (!byRound && !pending.includes(f)) continue;
    const base = commits.find(([, msg]) => foreign(msg))?.[0] ?? before;
    git("checkout", base, "--", f);
    touched.push(f);
    committed ||= byRound;
  }
  if (committed) {
    git("-c", "user.name=tpng", "-c", "user.email=tpng@localhost", "commit", "-q", "-m", "Protected files restored after the maintenance round", "--", ...touched);
  }
  return touched;
}

/** What the round needs from the machine; tests replace it. */
export const maintenance = {
  wishesPath,
  reasonToRun,
  openWishes,
  wishes: developmentWishes,
  prompt,
  serverCmd,
  runRound,
  guard: guardProtected,
  head: (): string => spawnSync("git", ["-C", paths.code, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
  codeChanged(before: string, after: string): boolean {
    if (!before || before === after) return false;
    const p = spawnSync("git", ["-C", paths.code, "diff", "--name-only", before, after], { encoding: "utf8" });
    return p.stdout.split(/\s+/).some((n) => CODE_FOLDERS.some((f) => n.startsWith(f)));
  },
  /** Builds the new code; the service restarts itself once no block runs. */
  restart(): string {
    const build = spawnSync("npm", ["run", "build"], { cwd: paths.code, encoding: "utf8" });
    if (build.status !== 0) return ` Build failed: ${(build.stdout + build.stderr).slice(-200)}`;
    requestRestart("maintenance round");
    return " Service restarts as soon as no block runs.";
  },
};

export async function maintenanceMain(): Promise<void> {
  // the maintenance round belongs to the company: while the company is paused, it rests too
  if (existsSync(join(paths.state, "PAUSE"))) {
    log("Maintenance round skipped: the company is paused");
    return;
  }
  const last = readJson<{ time?: string; open?: string[] }>(lastRoundFile(), {});
  if (!maintenance.reasonToRun(last.time ?? null, new Date(), last.open ?? [])) return; // nothing new since the last round
  writeJson(lastRoundFile(), { time: isoLocal(new Date()), open: maintenance.openWishes() });
  const day = strftime(new Date(), "%Y%m%d-%H%M%S");
  const runDir = join(paths.logs, "maintenance", day);
  mkdirSync(runDir, { recursive: true });
  const out = join(runDir, "answer.json");
  const before = maintenance.head();
  const openBefore = maintenance.openWishes();
  const env: NodeJS.ProcessEnv = {};
  for (const k of agentSetup.envKeys) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.PATH = `${agentSetup.path}:${join(homedir(), ".local", "bin")}`;
  const events = createWriteStream(join(runDir, "events.jsonl"));
  const code = await maintenance.runRound(out, events, maintenanceSettings.name, env, maintenanceSettings.runMinutes * 60);
  await new Promise<void>((r) => events.end(() => r()));
  if (code === "busy") {
    log(`Maintenance round ${day}: skipped, the Codex app held the session open for ${maintenanceSettings.busyMinutes} minutes`);
    return;
  }
  let answer: { repaired?: string[]; for_founder?: string[]; report?: string } | null;
  try {
    answer = JSON.parse(readFileSync(out, "utf8"));
  } catch {
    answer = null;
  }
  const open = maintenance.openWishes();
  reportAnswers(openBefore);
  log(`Maintenance round ${day}: exit ${code}, ${(answer?.report ?? "no answer").slice(0, 300)}${open.length ? ` Still open: ${open.join("; ")}.` : ""}`);
  const restored = maintenance.guard(before);
  if (restored.length) {
    notify(`The maintenance round changed protected files; I took it back: ${restored.join(", ")}. Repairs there are for you or development.`, "problem");
    log(`Maintenance round ${day}: protected files restored: ${restored.join(", ")}`);
  }
  const after = maintenance.head();
  let fresh = "";
  if (maintenance.codeChanged(before, after)) {
    const end = Date.now() + maintenanceSettings.waitMinutes * 60_000;
    while (Date.now() < end && blocksRunning()) await sleep(5);
    fresh = blocksRunning() ? ` Restart pending: there was no free moment within ${maintenanceSettings.waitMinutes} minutes.` : maintenance.restart();
  }
  if (!answer) {
    notify(`The maintenance round (Codex) ended without an answer (exit ${code}). Log: logs/maintenance/${day}.`, "problem");
    return;
  }
  const parts: string[] = [];
  if (answer.repaired?.length) parts.push(`Repaired: ${answer.repaired.join("; ")}.${fresh}`);
  if (answer.for_founder?.length) parts.push(`For you: ${answer.for_founder.join("; ")}`);
  if (!parts.length) return;
  // something for the founder to do comes on Telegram; a repair alone is an update in HQ
  if (answer.for_founder?.length) notify("Maintenance round: " + parts.join(" "), "you");
  else inform("Maintenance round: " + parts.join(" "));
}
