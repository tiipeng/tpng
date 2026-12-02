import type { CeoConfig, RuntimeName } from "@avs/shared";
import type { AgentConfig } from "./agent-config.js";
import type { Usage } from "./events.js";
import type { Watcher } from "./oversight.js";

/**
 * Which program runs an agent's block. Everything that differs between the runtimes lives behind this interface: the
 * command line, how the agent may write, where its home and login are, how the session id is found, where the
 * structured answer comes from and how the oversight reads the tool calls. CEO and units only talk to it.
 *
 * Per role: "runtime": "codex" | "claude" | "gemini", "model": a model name or null for the runtime's default. Per runtime,
 * company-wide under "runtimes" in ceo.json: home (its own config folder relative to the installation root, so agents
 * never use the founder's personal setup) and login ("subscription" or "api", an API key from the keychain).
 */
export interface Runtime {
  readonly name: RuntimeName;
  readonly title: string;
  readonly skillsDir: string;
  env(c: Partial<CeoConfig>): Record<string, string>;
  command(c: AgentConfig, thread: string | null, runDir: string, prompt: string, schema: string, writeDirs?: string[]): string[];
  thread(runDir: string): string | null;
  /** After the block: make sure the structured answer is in answer.json. */
  finish(runDir: string): void;
  usage(events: Record<string, unknown>[], runDir: string): Usage;
  watcher(c: Partial<CeoConfig>, thread: string | null, runDir: string): Watcher;
  models(c: Partial<CeoConfig>): string[];
  /**
   * A cheaper model of this runtime for work that does not need the strongest one: "light" (efficient, for routine work
   * that still needs judgment) or "lean" (fast and affordable, for easy work); null when the runtime offers none.
   */
  tierModel?(c: Partial<CeoConfig>, tier: "light" | "lean"): string | null;
  /** [ready, reason]: can an agent log in with this runtime? */
  ready(c: Partial<CeoConfig>): [boolean, string];
  configDir?(c: Partial<CeoConfig>): string;
  sessions?(c: Partial<CeoConfig>): string;
}
