import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Usage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number | null;
  /** How many times the model was called in the block: every tool call needs one more. */
  turns?: number | null;
  /** The counts are the conversation's totals so far (Codex), not the block's own. */
  cumulative?: boolean;
}

type Event = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === "number" ? v : 0);
const obj = (v: unknown): Event => (v && typeof v === "object" && !Array.isArray(v) ? (v as Event) : {});

/** Items of a Codex block that are no tool call: the model writes them within a call. */
const CODEX_TEXT = new Set(["agent_message", "reasoning"]);

/**
 * Session, answer and token use of a Codex block; Codex writes the answer itself into last_message.txt. Codex reports
 * the conversation's totals so far, and no number of model calls: that is one plus the tool calls.
 */
export function codexParse(events: Event[], attemptDir: string): [string | null, unknown, Usage] {
  let session: string | null = null;
  const totals = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
  let tools = 0;
  for (const e of events) {
    if (e.type === "thread.started") session = (e.thread_id as string) ?? null;
    if (e.type === "item.completed" && !CODEX_TEXT.has(String(obj(e.item).type))) tools++;
    if (e.type === "turn.completed") {
      const u = obj(e.usage);
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += num(u[k]);
    }
  }
  const usage: Usage = { ...totals, turns: tools + 1, cumulative: true };
  let result: unknown = null;
  const last = join(attemptDir, "last_message.txt");
  if (existsSync(last)) {
    try {
      result = JSON.parse(readFileSync(last, "utf8"));
    } catch {
      // not an answer
    }
  }
  return [session, result, usage];
}

/** Session, structured answer and token use of a Claude Code block, from its stream. */
export function claudeParse(events: Event[]): [string | null, unknown, Usage] {
  let session: string | null = null;
  let result: unknown = null;
  let usage: Usage = {};
  for (const e of events) {
    session = (e.session_id as string) || session;
    if (e.type === "result") {
      const u = obj(e.usage);
      usage = {
        input_tokens: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
        cached_input_tokens: num(u.cache_read_input_tokens),
        output_tokens: num(u.output_tokens),
        cost_usd: (e.total_cost_usd as number | undefined) ?? null,
        turns: (e.num_turns as number | undefined) ?? null,
      };
      result = e.structured_output ?? null;
      if (result === null) {
        try {
          result = JSON.parse(String(e.result ?? ""));
        } catch {
          result = null;
        }
      }
    }
  }
  return [session, result, usage];
}

/** The first JSON object in a text that parses: the whole text, a ```json block, or from a brace to the last one. */
export function jsonIn(text: string): unknown {
  const tries = [text.trim(), ...[...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]).reverse()];
  const end = text.lastIndexOf("}");
  for (let i = text.indexOf("{"); i >= 0 && i < end; i = text.indexOf("{", i + 1)) tries.push(text.slice(i, end + 1));
  for (const t of tries) {
    try {
      const v = JSON.parse(t);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      // not this part
    }
  }
  return null;
}

/**
 * Session, answer and token use of a Gemini CLI block, from its stream. Gemini has no answer schema of its own: the
 * answer is the JSON object at the end of its last message (the text after its last tool call).
 */
export function geminiParse(events: Event[]): [string | null, unknown, Usage] {
  let session: string | null = null;
  let last = "";
  let usage: Usage = {};
  let tools = 0;
  for (const e of events) {
    if (e.type === "init") session = (e.session_id as string) || session;
    else if (e.type === "tool_use" || e.type === "tool_result") {
      last = "";
      if (e.type === "tool_use") tools++;
    }
    else if (e.type === "message" && e.role === "assistant") last += String(e.content ?? "");
    else if (e.type === "result") {
      const s = obj(e.stats);
      usage = { input_tokens: num(s.input_tokens), cached_input_tokens: num(s.cached), output_tokens: num(s.output_tokens),
        cost_usd: null, turns: tools + 1 };
    }
  }
  return [session, last ? jsonIn(last) : null, usage];
}

/** The runtime's last error message, from the event log or stderr. */
export function runtimeError(events: Event[], attemptDir: string): string {
  for (const e of [...events].reverse()) {
    if (e.type === "error" || e.type === "turn.failed" || e.is_error || (e.type === "result" && e.status === "error")) {
      const msg = e.message || obj(e.error).message || e.result || e.subtype;
      return String(msg).slice(0, 500);
    }
  }
  const stderr = join(attemptDir, "stderr.log");
  const lines = existsSync(stderr) ? readFileSync(stderr, "utf8").split("\n").filter((l) => l.trim()) : [];
  return lines.slice(-5).join("\n").slice(0, 500);
}
