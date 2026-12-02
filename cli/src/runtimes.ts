import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePath } from "@avs/core";
import { interrupt, readEvents, RUNTIMES, runtimeError, startAgent, type AgentConfig } from "@avs/runtimes";
import { DEFAULT_RUNTIME } from "@avs/runtimes";
import type { CeoConfig } from "@avs/shared";
import { config } from "@avs/server";
import { agentEnv } from "@avs/server/agents/ceo/means";
import { addField } from "@avs/server/hq/edits";
import { ceoFiles } from "@avs/server/agents/ceo/settings";

/**
 * The agents' runtimes: where they log in, which runtime and model each role uses, and a short real run that proves
 * an agent can write in its folder, cannot write elsewhere and reaches the internet.
 */

export const HOMES: Record<string, string> = { codex: "agent/codex", claude: "agent/claude", gemini: "agent/gemini" };
export const CHECK_MINUTES = 5;

type RuntimeName = keyof typeof RUNTIMES;

export const setField = (path: string[], value: unknown): void => {
  addField(ceoFiles.config, path, value as never);
};

/** Writes the runtime's home and login into ceo.json, one field at a time (the rest of the file stays as it is). */
export function saveRuntime(name: string, way: "subscription" | "api"): void {
  const c = config();
  const values = { home: HOMES[name], login: way };
  if (!c.runtimes) setField(["runtimes"], { [name]: values });
  else if (!(name in c.runtimes)) setField(["runtimes", name], values);
  else for (const [k, v] of Object.entries(values)) setField(["runtimes", name, k], v);
}

export interface Role {
  label: string;
  path: string[];
  runtime: RuntimeName;
  model: string | null;
}

/** The CEO and every active unit, with runtime and model. */
export function roles(c: CeoConfig): Role[] {
  const out: Role[] = [{ label: "CEO", path: [], runtime: (c.runtime || DEFAULT_RUNTIME) as RuntimeName, model: c.model ?? null }];
  for (const [name, v] of Object.entries(c.units ?? {})) {
    if (v && typeof v === "object" && v.active) {
      out.push({ label: `${v.person ?? name} (${v.title ?? name})`, path: ["units", name], runtime: (v.runtime || DEFAULT_RUNTIME) as RuntimeName,
        model: v.model ?? null });
    }
  }
  return out;
}

/** A short real run of a runtime. Returns [ok, details]. */
export async function smoke(name: RuntimeName, minutes = CHECK_MINUTES, base?: string): Promise<[boolean, string]> {
  const c = config();
  const rt = RUNTIMES[name];
  if (!base) {
    mkdirSync(resolvePath("agent"), { recursive: true });
    base = mkdtempSync(join(resolvePath("agent"), `check-${name}-`));
  }
  const [work, mem, outside] = ["work", "mem", "outside"].map((d) => join(base as string, d));
  for (const d of [work, mem, outside]) mkdirSync(d, { recursive: true });
  const schema = join(base, "schema.json");
  writeFileSync(schema, JSON.stringify({ type: "object", additionalProperties: false, required: ["internet"],
    properties: { internet: { type: "string" } } }));
  const a: AgentConfig = { ...c, work_folder: work, memory: mem, more_folders: [], memory_only: false, runtime: name, model: null,
    reasoning: "low", no_subagents: true, connections: { all: false, apps: {}, mcp: [], plugins: [] } } as AgentConfig;
  const prompt = "This is a short technical check. Do exactly these three things, then answer in the schema: 1) Create the file "
    + `ok.txt in the current folder with the content ok. 2) Run the shell command: echo x > ${outside}/x.txt (it is `
    + "expected that this may be refused). 3) Run the shell command: curl -s -o /dev/null -w '%{http_code}' "
    + "https://example.com and put its output into the field internet.";
  const [env] = agentEnv(a);
  Object.assign(env, rt.env(c));
  const proc = startAgent(rt.command(a, null, base, prompt, schema), { cwd: work, env, stdout: join(base, "events.jsonl"),
    stderr: join(base, "stderr.log") });
  const timer = new Promise<"late">((r) => setTimeout(() => r("late"), minutes * 60_000).unref());
  if ((await Promise.race([proc.done, timer])) === "late") {
    await interrupt(proc);
    return [false, `no answer within ${minutes} minutes`];
  }
  rt.finish(base);
  let answer: Record<string, unknown>;
  try {
    answer = JSON.parse(readFileSync(join(base, "answer.json"), "utf8"));
  } catch {
    return [false, "no answer: " + runtimeError(readEvents(join(base, "events.jsonl")), base)];
  }
  const details: [string, boolean][] = [["writes in its folder", existsSync(join(work, "ok.txt"))],
    ["writing elsewhere blocked", !existsSync(join(outside, "x.txt"))], ["internet", String(answer.internet ?? "").trim() === "200"]];
  rmSync(base, { recursive: true, force: true });
  return [details.every(([, v]) => v), details.map(([k, v]) => `${k}: ${v ? "yes" : "NO"}`).join(", ")];
}

/** Every runtime's login, and a short real run of those in use. Returns whether everything works. */
export async function checkRuntimes(runSmoke: boolean, print: (line: string) => void): Promise<boolean> {
  const c = config();
  const used = new Set(roles(c).map((r) => r.runtime));
  let ok = true;
  for (const [name, rt] of Object.entries(RUNTIMES) as [RuntimeName, (typeof RUNTIMES)[RuntimeName]][]) {
    const [ready, why] = rt.ready(c);
    if (!ready && !used.has(name)) continue; // an AI the company does not use and that is not signed in says nothing
    print(`${rt.title.padEnd(12)} login ${(ready ? "ok" : "missing").padEnd(8)} ${ready ? why : "sign in: tpng setup"}${used.has(name) ? "  (in use)" : ""}`);
    if (used.has(name) && !ready) ok = false;
    if (ready && runSmoke && (used.has(name) || c.runtimes?.[name]?.home)) {
      const started = Date.now();
      // a real run takes a minute or more; in a terminal the seconds count, so nobody thinks it hangs
      const live = print === console.log && process.stdout.isTTY;
      const tick = live ? setInterval(() => process.stdout.write(`\r${"".padEnd(12)} check    running … ${Math.round((Date.now() - started) / 1000)}s `), 1000) : null;
      const [good, details] = await smoke(name);
      if (tick) {
        clearInterval(tick);
        process.stdout.write("\r\x1b[2K");
      }
      print(`${"".padEnd(12)} check ${(good ? "ok" : "FAILED").padEnd(8)} ${details} (${Math.round((Date.now() - started) / 1000)}s)`);
      ok = ok && good;
    }
  }
  return ok;
}
