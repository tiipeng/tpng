import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ceoFiles, type CeoConfig } from "./settings.js";

/** The memory folders of the agents: a git repository each, seeded with the files every block expects. */

/**
 * If conversation_reset changes in config/ceo.json, the conversation starts fresh, because running conversations do not
 * re-read their role. Returns true if that just happened.
 */
export function newConversation(c: { conversation_reset?: string | null },
  st: { thread?: string | null; conversation_mark?: string | null; tokens_total?: number }): boolean {
  const mark = c.conversation_reset;
  if (!mark || st.conversation_mark === mark) return false;
  delete st.thread;
  delete st.tokens_total;
  st.conversation_mark = mark;
  return true;
}

export function commitMemory(folder: string, message: string): void {
  spawnSync("git", ["-C", folder, "add", "-A"]);
  spawnSync("git", ["-C", folder, "-c", "user.name=ceo", "-c", "user.email=ceo@localhost", "commit", "-q", "-m", message]);
}

/** The CEO's memory: GOAL.md fresh from the configuration (changes there do not count) and the files it keeps. */
export function ensureCeoMemory(c: CeoConfig, seeds: (c: CeoConfig) => void): void {
  mkdirSync(c.memory, { recursive: true });
  if (!existsSync(join(c.memory, ".git"))) spawnSync("git", ["-C", c.memory, "init", "-q"]);
  copyFileSync(ceoFiles.goal, join(c.memory, "GOAL.md"));
  if (c.units) seeds(c);
  for (const [name, head] of [["STRATEGY.md", "# Strategy\n"], ["LESSONS.md", "# Lessons\n"], ["JOURNAL.md", "# Journal\n"],
    ["DECISIONS.md", "# Decisions of the founder\n"], ["REQUESTS.md", "# Requests for means\n"]]) {
    if (!existsSync(join(c.memory, name))) writeFileSync(join(c.memory, name), head);
  }
}
