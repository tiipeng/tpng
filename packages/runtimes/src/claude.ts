import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { credentials } from "@avs/core";
import { runtimeHome, runtimeSettings } from "./agent-config.js";
import { agentHomes, closedPaths, companyTools, readEvents, which } from "./environment.js";
import { claudeParse } from "./events.js";
import { readFrom, scan, type OversightEvent, type Watcher } from "./oversight.js";
import type { Runtime } from "./runtime.js";

export const CLAUDE_MODELS = ["opus", "sonnet", "haiku"];
type Item = Record<string, unknown>;

/** A Claude Code stream event as entries in the shape of Codex' session log (what the oversight reads). */
export function asItems(event: Item): Item[] {
  const items: Item[] = [];
  const content = ((event.message ?? {}) as Item).content ?? [];
  for (const c of Array.isArray(content) ? content : []) {
    if (!c || typeof c !== "object") continue;
    const part = c as Item;
    if (part.type === "tool_use") {
      const args = (part.input ?? {}) as Item;
      items.push({ type: "response_item", payload: { type: "function_call", name: part.name ?? "",
        arguments: typeof args.command === "string" ? args.command : JSON.stringify(args) } });
    } else if (part.type === "tool_result") {
      let out = part.content;
      if (Array.isArray(out)) {
        out = out.map((o) => (o && typeof o === "object" ? String((o as Item).text ?? "") : String(o))).join("\n");
      }
      items.push({ type: "response_item", payload: { type: "function_call_output", output: String(out || "") } });
    }
  }
  return items;
}

/** The oversight for Claude Code: reads the tool calls from the block's own event stream with the same rules. */
export class ClaudeWatch implements Watcher {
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
      this.thread = this.thread || (e.session_id as string) || null;
      items.push(...asItems(e));
    }
    return scan(items, this.seen);
  }
}

export const claude: Runtime = {
  name: "claude",
  title: "Claude Code",
  skillsDir: ".claude/skills",

  env(c) {
    const e: Record<string, string> = {};
    const home = runtimeHome(c, "claude");
    if (home) e.CLAUDE_CONFIG_DIR = home;
    if (runtimeSettings(c, "claude").login === "api") {
      const key = credentials.get("anthropic-api");
      if (key) e.ANTHROPIC_API_KEY = key;
    } else {
      const token = credentials.get("claude-token");
      if (token) e.CLAUDE_CODE_OAUTH_TOKEN = token;
    }
    return e;
  },

  command(c, thread, runDir, prompt, schema, writeDirs = []) {
    const work = c.memory_only ? c.memory : c.work_folder;
    const extra = c.memory_only ? [] : [c.memory, ...(c.more_folders ?? [])];
    extra.push(...writeDirs.map(String));
    if (existsSync(companyTools())) extra.push(companyTools());
    // the user folder stays closed except the company's folders and this agent's own (closedPaths)
    const closed = closedPaths([work, ...extra], agentHomes(c));
    // Bash runs in Claude Code's sandbox: writes only in the working folders, nothing closed readable. File tools may edit
    // only inside the working folders (acceptEdits); reading closed paths is denied for every tool ("//" marks an
    // absolute path in Claude Code's rules).
    const settingsFile = join(runDir, "claude-settings.json");
    writeFileSync(settingsFile, JSON.stringify({
      sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
        filesystem: { denyRead: closed } },
      permissions: { defaultMode: "acceptEdits", allow: ["WebFetch", "WebSearch", "Skill"],
        deny: [...closed.flatMap((s) => [`Read(/${s})`, `Read(/${s}/**)`]), "Bash(security:*)", "Bash(/usr/bin/security:*)"] },
    }, null, 1));
    const cmd = [which("claude"), "-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "project",
      "--settings", settingsFile, "--strict-mcp-config"];
    for (const d of new Set(extra)) if (d && d !== work) cmd.push("--add-dir", d);
    cmd.push("--json-schema", readFileSync(schema, "utf8"));
    if (c.no_subagents) cmd.push("--disallowedTools=Task,Agent"); // with "=", otherwise the list swallows the prompt
    if (c.model) cmd.push("--model", c.model);
    if (thread) cmd.push("--resume", thread);
    return [...cmd, prompt];
  },

  thread(runDir) {
    for (const e of readEvents(join(runDir, "events.jsonl"))) if (e.session_id) return e.session_id as string;
    return null;
  },

  /** Claude Code puts the structured answer into its last event; the shell expects it in answer.json. */
  finish(runDir) {
    const [, result] = claudeParse(readEvents(join(runDir, "events.jsonl")));
    if (result !== null && result !== undefined) writeFileSync(join(runDir, "answer.json"), JSON.stringify(result));
  },

  usage(events) {
    return claudeParse(events)[2];
  },

  watcher(_c, thread, runDir) {
    return new ClaudeWatch(runDir, thread);
  },

  models() {
    return [...CLAUDE_MODELS];
  },

  tierModel(_c, tier) {
    return tier === "light" ? "sonnet" : "haiku";
  },

  ready(c) {
    if (runtimeSettings(c, "claude").login === "api") {
      return credentials.get("anthropic-api") ? [true, "API key"] : [false, credentials.setupHint("anthropic-api")];
    }
    if (credentials.get("claude-token")) return [true, "Token"];
    const hint = credentials.setupHint("claude-token");
    return [false, "no token: claude setup-token, then " + hint.slice(hint.indexOf(": ") + 2)];
  },
};

