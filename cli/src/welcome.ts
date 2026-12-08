import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, paths, readJson, writeJson } from "@avs/core";
import { interrupt, RUNTIMES, startAgent, type AgentConfig } from "@avs/runtimes";
import { DEFAULT_RUNTIME } from "@avs/runtimes";
import type { FounderMessage } from "@avs/shared";
import { config } from "@avs/server";
import { agentEnv } from "@avs/server/agents/ceo/means";
import { archive, ceoFiles } from "@avs/server/agents/ceo/settings";
import { shippedTexts } from "@avs/server/hq/views";
import { doesOf } from "./start.js";

/**
 * The CEO's welcome: when the founder has signed in the AI, the CEO writes a few personal lines and introduces each
 * person of the team, in the founder's language. HQ shows it on its first opening; the greeting is also the
 * first message in the chat with the CEO. If the run does not work, a prepared welcome stands in, so it is never empty.
 */

export interface Welcome {
  greeting: string;
  intros: Record<string, string>;
  written: string;
  /** The AI wrote it, or the prepared text stood in. */
  by: "ceo" | "prepared";
  seen?: boolean;
}

export const welcomeFile = (): string => join(paths.state, "welcome.json");

/** The active team as the company has it: id, name, title. */
function people(): { unit: string; person: string; title: string }[] {
  const units = (config().units ?? {}) as Record<string, { active?: boolean; person?: string; title?: string } | string>;
  return Object.entries(units).filter(([k, v]) => !k.startsWith("_") && typeof v === "object" && v.active)
    .map(([unit, v]) => ({ unit, person: (v as { person?: string }).person ?? unit, title: (v as { title?: string }).title ?? unit }));
}

/** A word in the founder's language from the words AVS ships, English otherwise; {x} parts filled in. */
function say(language: string, text: string, vars: Record<string, string>): string {
  const own = shippedTexts(language)?.texts?.[text] ?? text;
  return Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), own);
}

/** The welcome that stands in when the AI could not write one. */
export function preparedWelcome(): Welcome {
  const c = config();
  const language = c.language ?? "English";
  const greeting = c.person
    ? say(language, "Hi {founder}, I am {person}, your AI employee at {studio}. I have read what you told me, and I start right away. "
      + "Write to me here whenever you like; I answer and keep you posted.", { founder: c.founder, studio: c.studio, person: c.person })
    : people().length ? say(language, "Hi {founder}, I am the CEO of {studio}. I have read what you told me about the business, and my team and I start on it today. "
      + "Write to me here whenever you like; I answer and keep you posted.", { founder: c.founder, studio: c.studio })
    : say(language, "Hi {founder}, I am the CEO of {studio}. I have read what you told me about the business, and I start on it today; "
      + "when the work needs more hands, I bring people in. Write to me here whenever you like; I answer and keep you posted.", { founder: c.founder, studio: c.studio });
  const intros = Object.fromEntries(people().map((p) => [p.unit, say(language, doesOf(p.unit, p.title), {})]));
  return { greeting, intros, written: isoLocal(new Date()), by: "prepared" };
}

const SCHEMA = { type: "object", additionalProperties: false, required: ["greeting", "intros"], properties: {
  greeting: { type: "string" },
  intros: { type: "array", items: { type: "object", additionalProperties: false, required: ["unit", "text"],
    properties: { unit: { type: "string" }, text: { type: "string" } } } },
} };

function prompt(): string {
  const c = config();
  const goal = existsSync(ceoFiles.goal) ? readFileSync(ceoFiles.goal, "utf8").split(/\n## (?:Metrics|What counts)/)[0] : "";
  const team = people().map((p) => `- ${p.unit}: ${p.person} (${p.title}), ${doesOf(p.unit, p.title, c.founder)}`).join("\n");
  const who = c.person ? `${c.person}, the AI employee of ${c.founder} at ${c.studio}` : `the CEO of ${c.studio}, a company of AI agents that works for ${c.founder}`;
  return `You are ${who}. ${c.founder} has just set you up and is about to open HQ for the first time. Write in ${c.language ?? "English"}.

What ${c.founder} told you about the business, and the goal:
${goal}

Your team:
${team || "- nobody else: you do the work yourself"}

Write two things.
greeting: three to five short sentences to ${c.founder}, by first name. Say in one sentence what you understood about the business, and in one what you${team ? " and the team" : ""} start with${c.person ? " today and what they get first" : " this week"}. End by inviting ${c.founder} to write to you here at any time. No mailbox, account or file is connected yet, ${c.founder} does that in HQ: do not say you read mails or look through anything before that. Warm, calm and concrete; no exclamation marks, no promises of results, no praise of the product.
intros: for each person of your team (unit as given above), one sentence in which you introduce them to ${c.founder} by name: what they will do first for this business.
This is only writing: change no files and do not look anything up. Answer in the schema.`;
}

/** Lets the CEO write the welcome with the company's own AI; the prepared one stands in if that does not work. */
export async function writeWelcome(minutes = 3): Promise<Welcome> {
  const existing = readJson<Welcome | null>(welcomeFile(), null);
  if (existing) return existing;
  const c = config();
  const name = (c.runtime || DEFAULT_RUNTIME) as keyof typeof RUNTIMES;
  const rt = RUNTIMES[name];
  let welcome = preparedWelcome();
  const base = mkdtempSync(join(paths.state, "welcome-"));
  try {
    if (rt.ready(c)[0]) {
      const work = join(base, "work");
      mkdirSync(work, { recursive: true });
      const schema = join(base, "schema.json");
      writeFileSync(schema, JSON.stringify(SCHEMA));
      const a = { ...c, work_folder: work, memory: work, more_folders: [], memory_only: false, runtime: name, model: null, reasoning: "low",
        no_subagents: true, connections: { all: false, apps: {}, mcp: [], plugins: [] } } as AgentConfig;
      const [env] = agentEnv(a);
      Object.assign(env, rt.env(c));
      const proc = startAgent(rt.command(a, null, base, prompt(), schema), { cwd: work, env, stdout: join(base, "events.jsonl"),
        stderr: join(base, "stderr.log") });
      const late = new Promise<"late">((r) => setTimeout(() => r("late"), minutes * 60_000).unref());
      if ((await Promise.race([proc.done, late])) === "late") await interrupt(proc);
      else {
        rt.finish(base);
        const answer = JSON.parse(readFileSync(join(base, "answer.json"), "utf8")) as { greeting?: string; intros?: { unit: string; text: string }[] };
        const units = new Set(people().map((p) => p.unit));
        if (answer.greeting?.trim()) {
          welcome = { greeting: answer.greeting.trim(), written: isoLocal(new Date()), by: "ceo",
            intros: { ...welcome.intros, ...Object.fromEntries((answer.intros ?? []).filter((i) => units.has(i.unit) && i.text.trim()).map((i) => [i.unit, i.text.trim()])) } };
        }
      }
    }
  } catch {
    // the prepared welcome stays
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  writeJson(welcomeFile(), welcome);
  archive([{ time: isoLocal(new Date()), source: "ceo", text: welcome.greeting } as FounderMessage]);
  return welcome;
}
