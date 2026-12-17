import { resolvePath } from "@avs/core";
import type { CeoConfig, Connections } from "@avs/shared";

/**
 * Everything a runtime needs to start one agent's block: the CEO's configuration, or a unit's derived from it
 * (work folder, memory, connections and limits of that unit). Folders are absolute.
 */
export type AgentConfig = CeoConfig & {
  work_folder: string;
  memory: string;
  more_folders: string[];
  memory_only?: boolean;
  no_subagents?: boolean;
  connections: Connections;
  chromeSessionUrl?: string;
  /** The block's endpoint for the shell's own tools (shell-tools.ts), if it has one. */
  shellToolsUrl?: string;
  write_dirs?: string[];
  docker_host?: string;
  /**
   * The size of a call's context at which the runtime sums the conversation up and goes on from the summary: the
   * company's conversation limit, so every call stays small; 0 or absent leaves the runtime's own point (near its window).
   */
  compact_tokens?: number;
};

/** The least a context may be summed up at: below it, the instructions alone would make it sum up again and again. */
export const MIN_COMPACT_TOKENS = 40_000;
/** The most of one tool's output (a page, a file) that goes into the context; the agent reads on in parts when it needs more. */
export const TOOL_OUTPUT_TOKENS = 6_000;

export interface RuntimeSettings {
  home?: string | null;
  login?: "subscription" | "api";
}

export function runtimeSettings(c: Pick<CeoConfig, "runtimes">, name: string): RuntimeSettings {
  return c.runtimes?.[name] ?? {};
}

/** The runtime's own config folder for agents, or null for the user's default. */
export function runtimeHome(c: Pick<CeoConfig, "runtimes">, name: string): string | null {
  const home = runtimeSettings(c, name).home;
  return home ? resolvePath(home) : null;
}
