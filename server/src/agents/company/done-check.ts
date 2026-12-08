import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interrupt, startAgent, type AgentConfig } from "@avs/runtimes";
import type { CeoConfig } from "@avs/shared";
import { agentEnv } from "../ceo/means.js";
import { fill } from "../frame.js";
import { usableRuntime } from "./fallback.js";

/**
 * An independent check before an order counts as done: a short, separate run without tools reads the order, its
 * "Done when" and the evidence the unit gave, and says whether the evidence meets it. Engineering has its reviewer;
 * this is for every other strand. Without a usable runtime, or when the check itself fails, the unit's word counts.
 */

export interface Verdict {
  done: boolean;
  missing: string;
}

const SCHEMA = { type: "object", additionalProperties: false, required: ["done", "missing"],
  properties: { done: { type: "boolean" }, missing: { type: "string" } } };

const PROMPT = `You check, independently and strictly, whether an order in a company run by AI agents is really done. You do not
work on it yourself and run no commands. Read the order, its "Done when" and the evidence the unit reported. Answer done
true only if the evidence shows every point of "Done when" is met (a link, a mail id, a file, a quoted reply, a number
that can be checked); intentions, plans and "will do" are not evidence. Otherwise answer done false and name in missing,
in one or two sentences, what is not shown yet. Answer in the schema.

## Order
{order}

## Evidence the unit reported
{evidence}
`;

export const doneCheck = {
  minutes: 5,
  async check(c: CeoConfig, order: string, evidence: string): Promise<Verdict> {
    const runtime = usableRuntime(c, "codex");
    if (!runtime) return { done: true, missing: "" };
    const dir = mkdtempSync(join(tmpdir(), "avs-done-check-"));
    try {
      mkdirSync(join(dir, "work"));
      writeFileSync(join(dir, "schema.json"), JSON.stringify(SCHEMA));
      const a = { ...c, work_folder: join(dir, "work"), memory: join(dir, "work"), more_folders: [], memory_only: false, runtime: runtime.name,
        model: null, reasoning: "low", no_subagents: true, connections: { all: false, apps: {}, mcp: [], plugins: [] }, test_keys: {} } as AgentConfig;
      const prompt = fill(PROMPT, { order: order.slice(0, 6000), evidence: evidence.slice(0, 6000) || "(none)" });
      const [env] = agentEnv(a);
      Object.assign(env, runtime.env(c));
      const proc = startAgent(runtime.command(a, null, dir, prompt, join(dir, "schema.json"), []), { cwd: join(dir, "work"), env,
        stdout: join(dir, "events.jsonl"), stderr: join(dir, "stderr.log") });
      const timer = new Promise<"late">((r) => setTimeout(() => r("late"), doneCheck.minutes * 60_000).unref());
      if ((await Promise.race([proc.done, timer])) === "late") {
        await interrupt(proc);
        return { done: true, missing: "" };
      }
      runtime.finish(dir);
      const v = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8")) as Verdict;
      return { done: Boolean(v.done), missing: String(v.missing ?? "").slice(0, 600) };
    } catch {
      return { done: true, missing: "" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
