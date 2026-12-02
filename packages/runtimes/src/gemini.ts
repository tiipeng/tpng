import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { credentials } from "@avs/core";
import { runtimeHome, runtimeSettings, type AgentConfig } from "./agent-config.js";
import { agentHomes, closedPaths, companyTools, readEvents, which } from "./environment.js";
import { geminiParse } from "./events.js";
import { readFrom, scan, type OversightEvent, type Watcher } from "./oversight.js";
import type { Runtime } from "./runtime.js";
import { SANDBOX_EXEC, seatbeltProfile } from "./seatbelt.js";

/**
 * Gemini CLI as a runtime. It runs its tools inside its own process and has no answer schema, so the shell gives it
 * both: the whole program runs in a macOS sandbox written for the block (writes only in the agent's folders, the closed
 * paths unreadable, no keychain), and the prompt asks for the answer as a JSON object at the end of the last message.
 * Because the program itself runs in that sandbox, its own sign-in in its home stays readable for its commands; API keys
 * in the environment are hidden from them (Gemini's own redaction).
 */

export const GEMINI_MODELS = ["gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-2.5-pro", "gemini-2.5-flash"];
type Item = Record<string, unknown>;

/** A Gemini CLI stream event as entries in the shape of Codex' session log (what the oversight reads). */
export function geminiItems(event: Item): Item[] {
  if (event.type === "tool_use") {
    const args = (event.parameters ?? {}) as Item;
    return [{ type: "response_item", payload: { type: "function_call", name: event.tool_name ?? "",
      arguments: typeof args.command === "string" ? args.command : JSON.stringify(args) } }];
  }
  if (event.type === "tool_result") {
    const error = (event.error ?? {}) as Item;
    return [{ type: "response_item", payload: { type: "function_call_output", output: String(event.output ?? error.message ?? "") } }];
  }
  return [];
}

/** The oversight for Gemini CLI: reads the tool calls from the block's own event stream with the same rules. */
export class GeminiWatch implements Watcher {
  readonly path: string;
  pos = 0;
  thread: string | null;
  readonly seen = new Set<string>();

  constructor(runDir: string, thread: string | null = null) {
    this.path = join(runDir, "events.jsonl");
    this.thread = thread;
  }

  follow(thread: string): void {
    this.thread = thread;
  }

  poll(): OversightEvent[] {
    if (!existsSync(this.path)) return [];
    const [text, next] = readFrom(this.path, this.pos);
    this.pos = next;
    const items: Item[] = [];
    for (const line of text.split("\n")) {
      let e: Item;
      try {
        e = JSON.parse(line) as Item;
      } catch {
        continue;
      }
      if (!e || typeof e !== "object") continue;
      if (e.type === "init") this.thread = this.thread || (e.session_id as string) || null;
      items.push(...geminiItems(e));
    }
    return scan(items, this.seen);
  }
}

/** The end of every Gemini prompt: Gemini has no schema option, so the answer's form is part of the prompt. */
export function answerRequest(schema: string): string {
  return "\n\nWhen you are done, end your last message with your answer as one JSON object and nothing after it. It must "
    + `match this JSON schema:\n${readFileSync(schema, "utf8")}`;
}

export function geminiCommand(c: AgentConfig, thread: string | null, runDir: string, prompt: string, schema: string,
  writeDirs: string[] = []): string[] {
  const work = c.memory_only ? c.memory : c.work_folder;
  const extra = c.memory_only ? [] : [c.memory, ...(c.more_folders ?? [])];
  extra.push(...writeDirs.map(String));
  if (existsSync(companyTools())) extra.push(companyTools());
  const home = runtimeHome(c, "gemini");
  const own = home ? [home] : [];
  // the program reads its own home and the block's files; the other runtimes' homes and everything closed stay unreadable
  const closed = closedPaths([work, ...extra, ...own, runDir], agentHomes(c).filter((h) => h !== home));
  const profile = join(runDir, "gemini.sb");
  writeFileSync(profile, seatbeltProfile([work, ...extra, ...own], closed));
  // the agent's test keys reach its commands; the runtime's own key does not
  const settings = join(runDir, "gemini-settings.json");
  writeFileSync(settings, JSON.stringify({
    privacy: { usageStatisticsEnabled: false },
    telemetry: { enabled: false },
    security: { environmentVariableRedaction: { enabled: true,
      allowed: [...Object.keys(c.test_keys ?? {}).filter((k) => !k.startsWith("_")), "NPM_CONFIG_CACHE", "DOCKER_HOST"],
      blocked: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] } },
  }, null, 1));
  const cmd = [SANDBOX_EXEC, "-f", profile, "/usr/bin/env", `GEMINI_CLI_SYSTEM_SETTINGS_PATH=${settings}`, which("gemini"),
    "--output-format", "stream-json", "--approval-mode", "yolo", "--skip-trust"];
  for (const d of new Set(extra)) if (d && d !== work) cmd.push("--include-directories", d);
  if (c.model) cmd.push("--model", c.model);
  cmd.push(...(thread ? ["--resume", thread] : ["--session-id", randomUUID()]));
  return [...cmd, "--prompt", prompt + answerRequest(schema)];
}

export const gemini: Runtime = {
  name: "gemini",
  title: "Gemini CLI",
  skillsDir: ".agents/skills",

  env(c) {
    // its own sign-in lives in a file in its home, not in the keychain, which the sandbox closes
    const e: Record<string, string> = { GEMINI_FORCE_FILE_STORAGE: "true" };
    const home = runtimeHome(c, "gemini");
    if (home) e.GEMINI_CLI_HOME = home;
    if (runtimeSettings(c, "gemini").login === "api") {
      const key = credentials.get("gemini-api");
      if (key) e.GEMINI_API_KEY = key;
    } else e.GOOGLE_GENAI_USE_GCA = "true";
    return e;
  },

  command(c, thread, runDir, prompt, schema, writeDirs = []) {
    return geminiCommand(c, thread, runDir, prompt, schema, writeDirs);
  },

  thread(runDir) {
    return geminiParse(readEvents(join(runDir, "events.jsonl")))[0];
  },

  /** The answer is the JSON object at the end of the last message; the shell expects it in answer.json. */
  finish(runDir) {
    const [, result] = geminiParse(readEvents(join(runDir, "events.jsonl")));
    if (result !== null && result !== undefined) writeFileSync(join(runDir, "answer.json"), JSON.stringify(result));
  },

  usage(events) {
    return geminiParse(events)[2];
  },

  watcher(_c, thread, runDir) {
    return new GeminiWatch(runDir, thread);
  },

  models() {
    return [...GEMINI_MODELS];
  },

  tierModel(_c, tier) {
    const flash = GEMINI_MODELS.filter((m) => m.includes("flash"));
    return (tier === "light" ? flash[0] : flash.at(-1)) ?? null;
  },

  ready(c) {
    if (runtimeSettings(c, "gemini").login === "api") {
      return credentials.get("gemini-api") ? [true, "API key"] : [false, credentials.setupHint("gemini-api")];
    }
    const home = runtimeHome(c, "gemini");
    if (!home) return [false, "no home for agents: tpng setup"];
    // only whether a sign-in exists, never its content
    const dir = join(home, ".gemini");
    const signedIn = ["oauth_creds.json", "gemini-credentials.json"].some((f) => existsSync(join(dir, f)));
    return signedIn ? [true, "signed in"] : [false, `not signed in: GEMINI_CLI_HOME=${home} GEMINI_FORCE_FILE_STORAGE=true gemini`];
  },
};
